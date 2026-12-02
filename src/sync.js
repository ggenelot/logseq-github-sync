// Commande « GitHub : synchroniser ».
//  1. Importe les issues et PR sans nœud (ouvertes, ou toutes selon le réglage).
//  2. GitHub → Logseq : type, état, url, date, labels, branche, milestone.
//  3. Fusion 3 voies : titre (titre du bloc), corps (pr-body), parent (projet-parent).
// Les projets sans pr-number et ceux renvoyés par la requête d'exclusion ne sont jamais touchés.

import { GithubApiError, addSubIssue, fetchAll, removeSubIssue, updateIssue } from './github.js';
import { saveReport } from './report.js';
import { GITHUB_STATE, LOGSEQ_STATUS, PROJECT_STATUS, githubStatus, logseqStatus, normalizeItems, resolve3 } from './plan.js';
import {
  P, STATUS_IDENT, TAG_PR, TAG_PROJECT, closedValues, createNode, ensureDateProperty, readDate, setDate, resolveProperty, readUserValue, writeUserValue, dropShadowProperty, findTagUuid, queryNumbers, readNode, readStatuses, setClosedValue, hasUserProperty, ensureSchema, getProjectNodes, readProp, readRefId,
  readString, setParentRef, setProp, setTitle, setUserProperty,
} from './graph.js';
import { runExclusionQuery } from './query.js';
import { addItem, fetchProject, setFieldValue } from './project.js';
import { getSettings } from './settings.js';

const errMsg = (err) => (err instanceof GithubApiError ? err.message : String(err?.message || err));

function abort(message) {
  saveReport({ niveau: 'error', message });
  return logseq.UI.showMsg(message, 'error');
}

export async function runSync({ quiet = false } = {}) {
  const isDb = await logseq.App.checkCurrentIsDbGraph().catch(() => false);
  if (!isDb) return abort('GitHub Sync nécessite un graphe DB.');

  const s = getSettings();
  if (!s) return abort('Renseigne le dépôt (owner/nom) et le token dans les réglages du plugin.');

  let excluded;
  try {
    excluded = await runExclusionQuery(s.excludeQuery);
  } catch (err) {
    return abort(`Requête d'exclusion invalide, rien n'a été synchronisé : ${errMsg(err)}`);
  }

  let items;
  try {
    const { issues, pulls } = await fetchAll(s.repo, s.token);
    items = normalizeItems(issues, pulls, s.repo);
  } catch (err) {
    return abort(errMsg(err));
  }

  // Propriétés existantes de l'utilisateur (ex. rôle, de type nœud) : utilisées telles
  // quelles ; le plugin ne crée que leur baseline.
  const userProps = new Map();
  const shadowDropped = [];
  for (const { name } of s.projectFields) {
    const prop = await resolveProperty(name);
    if (prop && !prop.own) {
      userProps.set(name, { ...prop, name });
      if (await dropShadowProperty(name)) shadowDropped.push(name);
    }
  }
  await ensureSchema(s.projectFields.flatMap(({ name }) => (userProps.has(name) ? [`${name}-synced`] : [name, `${name}-synced`])));

  const warningsEarly = shadowDropped.map((n) => `doublon « ${n} » créé par le plugin supprimé : ta propriété ${n} est utilisée`);
  let project = null;
  if (s.projectNumber) {
    try {
      project = await fetchProject(s.token, s.repo.split('/')[0], s.projectNumber, s.repo);
      for (const { name, value } of s.projectFields) {
        const field = findField(project, value);
        if (!field) warningsEarly.push(`champ « ${value} » absent du Project`);
        else if (field.dataType === 'DATE' && !userProps.has(name)) {
          const { migrated, lost } = await ensureDateProperty(name);
          if (migrated || lost) warningsEarly.push(`« ${name} » converti en date (${migrated} valeurs reprises${lost ? `, ${lost} reprises du Project` : ''})`);
        }
      }
      if (s.projectStatusField && !findField(project, s.projectStatusField)) warningsEarly.push(`champ « ${s.projectStatusField} » absent du Project`);
    } catch (err) {
      warningsEarly.push(`champs du Project ignorés : ${errMsg(err)}`);
    }
  }

  // pr-number lus aussi dans la base : un nœud que getTagObjects ne renvoie pas encore
  // (ou dont getBlockProperties renvoie la référence) ne doit pas être réimporté.
  const graph = await queryNumbers();
  let nodes = withNumbers(await getProjectNodes([...graph.present]), graph.numbers);
  const warnings = new Set(warningsEarly);
  const created = await importMissing(nodes, items, s, warnings, graph);
  const imported = created.length;
  if (imported > 0) {
    const fresh = await getProjectNodes([...(await queryNumbers()).present]);
    const seen = new Set(fresh.map((n) => n.uuid));
    for (const uuid of created) if (!seen.has(uuid)) fresh.push(await readNode(uuid));
    nodes = withNumbers(fresh, (await queryNumbers()).numbers);
  }
  console.log('[github-sync]', { withPrNumberInDb: graph.present.size, numbersRead: graph.numbers.size, nodes: nodes.length, linked: nodes.filter((n) => n.number !== null).length, imported });

  const active = nodes.filter((n) => n.number !== null && !excluded.has(n.uuid));
  const groups = new Map();
  for (const n of active) groups.set(n.number, [...(groups.get(n.number) || []), n]);

  const ctx = {
    s, items, byNumber: new Map(), byId: new Map(),
    warnings,
    project,
    projectField: (name) => findField(project, name),
    userProps,
    statuses: await readStatuses(),
    statusValues: await closedValues(STATUS_IDENT),
  };
  for (const n of nodes) {
    if (n.id != null) ctx.byId.set(n.id, n);
    if (n.number !== null && !ctx.byNumber.has(n.number)) ctx.byNumber.set(n.number, n);
  }

  const stats = { ok: 0, error: 0, imported };
  const errors = []; // { numero, titre, erreur }
  const fail = (node, number, error) => errors.push({ numero: number, titre: node.title, erreur: error });
  const nowIso = new Date().toISOString();
  for (const [number, group] of groups) {
    if (group.length > 1) {
      for (const n of group) {
        await setStatus(n, 'error', `doublon #${number}`);
        fail(n, number, `doublon #${number}`);
      }
      stats.error += group.length;
      continue;
    }
    const node = group[0];
    const item = items.get(number);
    if (!item) {
      await setStatus(node, 'error', `#${number} introuvable sur ${s.repo}`);
      fail(node, number, `introuvable sur ${s.repo}`);
      stats.error++;
      continue;
    }
    const { problems, changed } = await syncNode(node, item, ctx);
    if (problems.length) {
      await setStatus(node, 'error', problems.join(' · '));
      fail(node, number, problems.join(' · '));
      stats.error++;
    } else {
      if (changed) await setProp(node, P.lastSyncedAt, nowIso);
      await setStatus(node, 'ok', '');
      stats.ok++;
    }
  }

  const msg = `${stats.ok} synchronisés · ${stats.imported} importés · ${stats.error} en erreur`;
  const level = stats.error || warnings.size ? 'warning' : 'success';
  const full = [msg, ...warnings].join('\n');
  saveReport({ niveau: level, message: msg, avertissements: [...warnings], erreurs: errors });
  if (!quiet || level !== 'success') await logseq.UI.showMsg(full, level);
  return stats;
}

function findField(project, name) {
  if (!project) return null;
  const key = [...project.fields.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? { name: key, ...project.fields.get(key) } : null;
}

function withNumbers(nodes, graphNumbers) {
  for (const n of nodes) if (graphNumbers.has(n.uuid)) n.number = graphNumbers.get(n.uuid);
  return nodes;
}

async function importMissing(nodes, items, s, warnings, graph) {
  const graphNumbers = graph.numbers;
  // Un pr-number présent mais illisible : on n'importe rien, sinon doublons.
  const unreadable = nodes.filter((n) => n.hasNumberProp && n.number === null);
  const unreadableInDb = [...graph.present].filter((u) => !graphNumbers.has(u) && !nodes.some((n) => n.uuid === u && n.number !== null));
  if (unreadable.length || unreadableInDb.length) {
    warnings.add(`import suspendu : ${Math.max(unreadable.length, unreadableInDb.length)} pr-number illisible(s)`);
    console.warn('[github-sync] pr-number illisibles', unreadable.map((n) => ({ uuid: n.uuid, raw: readProp(n.props, P.number) })), unreadableInDb);
    return [];
  }
  const known = new Set([...nodes.map((n) => n.number).filter((n) => n !== null), ...graphNumbers.values()]);
  const todo = [...items.values()].filter((i) => !known.has(i.number) && (i.state === 'open' || s.importClosed));
  if (!todo.length) return [];
  let tagProject;
  let tagPr;
  try {
    tagProject = await findTagUuid(TAG_PROJECT);
    tagPr = todo.some((i) => i.kind === 'pr') ? await findTagUuid(TAG_PR) : null;
  } catch (err) {
    warnings.add(`import impossible : ${err.message}`);
    return [];
  }
  const created = [];
  for (const item of todo) {
    let block;
    try {
      block = await createNode(s.importPage, item.title, item.kind === 'pr' ? [tagProject, tagPr] : [tagProject]);
    } catch (err) {
      warnings.add(`import arrêté à #${item.number} : ${err.message}`);
      break;
    }
    await setProp({ uuid: block.uuid, props: {} }, P.number, item.number);
    for (const { name, value } of s.importProperties) {
      try {
        await setUserProperty(block.uuid, name, value);
      } catch (err) {
        warnings.add(`${name}:: ${value} non appliqué (${err.message})`);
      }
    }
    created.push(block.uuid);
  }
  return created;
}

async function setStatus(node, status, error) {
  await setProp(node, P.status, status);
  await setProp(node, P.error, error);
}

async function syncNode(node, item, ctx) {
  const { s } = ctx;
  const problems = [];
  let changed = false;
  const mark = (wrote) => { changed = changed || wrote; };

  // Propriétés par défaut (réglage), seulement si absentes.
  for (const { name, value } of s.importProperties) {
    try {
      if (!(await hasUserProperty(node.uuid, name))) mark(await setUserProperty(node.uuid, name, value) !== false);
    } catch (err) {
      ctx.warnings.add(`${name}:: ${value} non appliqué (${err.message})`);
    }
  }

  mark(await setProp(node, P.type, item.kind));
  mark(await setProp(node, P.state, item.state));
  mark(await setProp(node, P.url, item.url));
  mark(await setProp(node, P.updatedAt, item.updatedAt));
  mark(await setProp(node, P.labels, item.labels));
  mark(await setProp(node, P.branch, item.branch));
  mark(await setProp(node, P.milestone, item.milestone));

  // Titre et corps : une seule requête PATCH pour ce qui part vers GitHub.
  const patch = {};
  const afterPush = [];
  const textFields = [
    { label: 'titre', gh: 'title', L: node.title, S: readString(node.props, P.titleSynced), G: item.title,
      hasBaseline: readProp(node.props, P.titleSynced) !== undefined,
      writeLocal: (v) => setTitle(node, v), baseline: P.titleSynced },
    { label: 'corps', gh: 'body', L: readString(node.props, P.body), S: readString(node.props, P.bodySynced), G: item.body,
      hasBaseline: true, // un corps vide ne laisse pas de baseline : pas de garde ici
      writeLocal: (v) => setProp(node, P.body, v), baseline: P.bodySynced },
  ];
  for (const f of textFields) {
    // Titre jamais synchronisé (ancien nœud) : Logseq l'emporte (choix de l'utilisateur),
    // sauf s'il est vide.
    let r = resolve3(f.S, f.L, f.G);
    if (!f.hasBaseline && f.L !== f.G) r = f.L === '' ? { action: 'pull', value: f.G } : { action: 'push', value: f.L };
    if (r.action === 'conflict') problems.push(`conflit sur le ${f.label}`);
    else if (r.action === 'pull') {
      mark(await f.writeLocal(r.value));
      mark(await setProp(node, f.baseline, r.value));
    } else if (r.action === 'converged') {
      mark(await setProp(node, f.baseline, r.value));
    } else if (r.action === 'push') {
      patch[f.gh] = r.value;
      afterPush.push([f.baseline, r.value]);
    }
  }
  // Statut : Logseq (natif) ↔ état GitHub. Une PR ne se ferme ni ne se merge d'ici.
  let curStatus = ctx.statuses.get(node.uuid);
  {
    const L = logseqStatus(curStatus);
    const S = readString(node.props, P.statusSynced);
    const G = githubStatus(item);
    let r = resolve3(S, L, G);
    // Jamais synchronisé : un statut Logseq par défaut (ouvert) prend celui de GitHub ;
    // Done/Canceled l'emporte sur GitHub pour une issue, pas pour une PR (lecture seule).
    if (!S) r = L === G ? { action: 'converged', value: G } : L === 'open' || item.kind === 'pr' ? { action: 'pull', value: G } : { action: 'push', value: L };
    if (r.action === 'conflict') problems.push('conflit sur le statut');
    else if (r.action === 'converged') mark(await setProp(node, P.statusSynced, r.value));
    else if (r.action === 'pull') {
      const target = ctx.statusValues.find((v) => v.ident === `logseq.property/status.${LOGSEQ_STATUS[r.value]}`);
      try {
        if (!target) throw new Error(`statut ${LOGSEQ_STATUS[r.value]} introuvable`);
        mark(await setClosedValue(node.uuid, STATUS_IDENT, target));
        curStatus = LOGSEQ_STATUS[r.value];
        mark(await setProp(node, P.statusSynced, r.value));
      } catch (err) {
        problems.push(`statut non écrit : ${err.message}`);
      }
    } else if (r.action === 'push') {
      if (item.kind === 'pr') problems.push("statut d'une PR : se change sur GitHub (merge ou fermeture)");
      else {
        Object.assign(patch, GITHUB_STATE[r.value]);
        afterPush.push([P.statusSynced, r.value]);
      }
    }
  }

  if (Object.keys(patch).length) {
    try {
      await updateIssue(s.repo, s.token, item.number, patch);
      for (const [prop, value] of afterPush) mark(await setProp(node, prop, value));
    } catch (err) {
      problems.push(`envoi échoué : ${errMsg(err)}`);
    }
  }

  // Champs du GitHub Project ↔ propriétés Logseq (texte).
  if (ctx.project) {
    const pItem = ctx.project.items.get(item.number);
    for (const { name: prop, value: fieldName } of s.projectFields) {
      const field = ctx.projectField(fieldName);
      if (!field) continue;
      const userProp = ctx.userProps.get(prop);
      const isDate = field.dataType === 'DATE';
      let L;
      try {
        L = userProp ? await readUserValue(node.uuid, userProp) : isDate ? await readDate(node.uuid, prop) : readString(node.props, prop).trim();
      } catch (err) {
        problems.push(`${prop} illisible : ${err.message}`);
        continue;
      }
      const S = readString(node.props, `${prop}-synced`);
      const G = pItem?.values.get(field.name) || '';
      const r = resolve3(S, L, G);
      if (r.action === 'conflict') problems.push(`conflit sur ${prop}`);
      else if (r.action === 'pull') {
        try {
          mark(userProp ? await writeUserValue(node.uuid, userProp, r.value)
            : isDate ? await setDate(node.uuid, prop, r.value) : await setProp(node, prop, r.value));
        } catch (err) {
          problems.push(`${prop} non écrit : ${err.message}`);
          continue;
        }
        mark(await setProp(node, `${prop}-synced`, r.value));
      } else if (r.action === 'converged') mark(await setProp(node, `${prop}-synced`, r.value));
      else if (r.action === 'push') {
        try {
          let itemId = pItem?.id;
          if (!itemId) {
            itemId = await addItem(s.token, ctx.project.id, item.nodeId);
            ctx.project.items.set(item.number, { id: itemId, values: new Map() });
          }
          await setFieldValue(s.token, ctx.project.id, itemId, field, r.value);
          mark(await setProp(node, `${prop}-synced`, r.value));
        } catch (err) {
          problems.push(`${prop} non envoyé : ${errMsg(err)}`);
        }
      }
    }
  }

  // Status du Project ↔ statut Logseq (issues seulement : une PR suit son état GitHub).
  const statusField = ctx.project && s.projectStatusField && item.kind === 'issue' ? ctx.projectField(s.projectStatusField) : null;
  if (statusField) {
    const pItem = ctx.project.items.get(item.number);
    const mapped = PROJECT_STATUS[curStatus];
    const S = readString(node.props, P.projectStatusSynced);
    // Statut Logseq sans équivalent (Backlog, waiting…) ou absent : pas d'avis sur le
    // Project, qui garde la main.
    const L = mapped || S;
    const G = pItem?.values.get(statusField.name) || '';
    let r = resolve3(S, L, G);
    if (!S) {
      // Premier passage : un statut Logseq par défaut (aucun, Todo) prend celui du
      // Project ; un statut correspondant (Doing, Done) y est envoyé ; sinon on note
      // seulement la valeur du Project.
      if (mapped && mapped === G) r = { action: 'converged', value: G };
      else if (G && (!curStatus || curStatus === 'todo')) r = { action: 'pull', value: G };
      else if (mapped) r = { action: 'push', value: mapped };
      else if (G) r = { action: 'converged', value: G };
      else r = { action: 'noop' };
    }
    if (r.action === 'conflict') problems.push('conflit sur le Status du Project');
    else if (r.action === 'converged') mark(await setProp(node, P.projectStatusSynced, r.value));
    else if (r.action === 'pull') {
      const logseqName = Object.keys(PROJECT_STATUS).find((k) => PROJECT_STATUS[k].toLowerCase() === r.value.toLowerCase());
      const target = logseqName && ctx.statusValues.find((v) => v.ident === `logseq.property/status.${logseqName}`);
      if (!target) problems.push(`Status « ${r.value} » sans équivalent Logseq`);
      else {
        try {
          mark(await setClosedValue(node.uuid, STATUS_IDENT, target));
          curStatus = logseqName;
          mark(await setProp(node, P.projectStatusSynced, r.value));
        } catch (err) {
          problems.push(`statut non écrit : ${err.message}`);
        }
      }
    } else if (r.action === 'push' && mapped) {
      try {
        let itemId = pItem?.id;
        if (!itemId) {
          itemId = await addItem(s.token, ctx.project.id, item.nodeId);
          ctx.project.items.set(item.number, { id: itemId, values: new Map() });
        }
        await setFieldValue(s.token, ctx.project.id, itemId, statusField, mapped);
        mark(await setProp(node, P.projectStatusSynced, mapped));
      } catch (err) {
        problems.push(`Status non envoyé : ${errMsg(err)}`);
      }
    }
  }

  // Parent.
  const parentNode = ctx.byId.get(readRefId(readProp(node.props, P.parent)));
  const hasRef = readRefId(readProp(node.props, P.parent)) != null;
  if (hasRef && (!parentNode || parentNode.number === null)) {
    problems.push("le projet parent n'a pas encore d'issue GitHub");
  } else {
    const L = parentNode ? String(parentNode.number) : '';
    const S = readString(node.props, P.parentSynced);
    const G = item.parent ? String(item.parent) : '';
    const r = resolve3(S, L, G);
    if (r.action === 'conflict') problems.push('conflit sur le parent');
    else if (r.action === 'pull') {
      const target = r.value ? ctx.byNumber.get(Number(r.value)) : null;
      if (!r.value || target?.id != null) {
        mark(await setParentRef(node, target ? target.id : null));
        mark(await setProp(node, P.parentSynced, r.value));
      }
      // Sinon : le parent n'est pas (encore) importé, on réessaiera au prochain passage.
    } else if (r.action === 'converged') {
      mark(await setProp(node, P.parentSynced, r.value));
    } else if (r.action === 'push') {
      if (item.kind === 'pr') {
        problems.push('pour une PR, le parent se change avec « Closes #n » dans le corps');
      } else {
        try {
          if (r.value) await addSubIssue(s.repo, s.token, Number(r.value), item.id);
          else await removeSubIssue(s.repo, s.token, Number(G), item.id);
          mark(await setProp(node, P.parentSynced, r.value));
        } catch (err) {
          problems.push(`parent non envoyé : ${errMsg(err)}`);
        }
      }
    }
  }

  return { problems, changed };
}

