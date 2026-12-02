import { fetchAll } from './github.js';
import {
  P, TAG_PR, TAG_PROJECT, STATUS_IDENT,
  classMembers, closedValues, findTagUuid, getProjectNodes, one, propertyIdents, q, queryNumbers, tagObjects,
} from './graph.js';
import { fetchProject } from './project.js';
import { runExclusionQuery } from './query.js';
import { getSettings } from './settings.js';

const PAGE = 'GitHub diagnostic';

async function step(fn) {
  try {
    return await fn();
  } catch (err) {
    return { erreur: String(err?.message || err) };
  }
}

const sample = (arr, n = 3) => (Array.isArray(arr) ? { total: arr.length, exemples: arr.slice(0, n) } : arr);

// Ce que le graphe et GitHub renvoient réellement, sans rien modifier hors de la page
// « GitHub diagnostic ». Le token n'est jamais écrit.
export async function collectDiagnostic() {
  const raw = logseq.settings || {};
  const s = getSettings();
  const out = {};

  out.logseq = await step(async () => {
    const info = await logseq.App.getInfo();
    return { version: info?.version, graphe_db: await logseq.App.checkCurrentIsDbGraph() };
  });
  out.reglages = {
    depot: raw.githubRepo, token_renseigne: Boolean(raw.githubToken), page_import: raw.importPage,
    proprietes_par_defaut: raw.importProperties, numero_project: raw.projectNumber,
    champs_project: raw.projectFields, exclusion: raw.excludeQuery,
  };

  out.classes = await step(async () => {
    const rows = await q('[:find ?u ?t ?i :where [?tag :db/ident :logseq.class/Tag] [?c :block/tags ?tag] [?c :block/title ?t] [?c :block/uuid ?u] [(get-else $ ?c :db/ident :none) ?i]]');
    return rows.filter((r) => [TAG_PROJECT, TAG_PR].includes(String(r[1]).toLowerCase()) || /projet|^pr$/i.test(String(r[1])));
  });
  for (const tag of [TAG_PROJECT, TAG_PR]) {
    out[`tag_${tag}`] = {
      uuid: await step(() => findTagUuid(tag)),
      getTagObjects_par_titre: await step(async () => sample((await logseq.Editor.getTagObjects(tag))?.map((b) => b.uuid))),
      getTagObjects_par_uuid: await step(async () => sample((await tagObjects(tag)).map((b) => b?.uuid))),
      datalog: await step(async () => sample(await classMembers(tag))),
    };
  }

  out.forme_requete_une_variable = await step(async () => {
    const rows = await q('[:find ?u :where [?b :block/tags ?c] [?c :db/ident :logseq.class/Tag] [?b :block/uuid ?u]]');
    return { brut: rows.slice(0, 2), type_ligne: Array.isArray(rows[0]) ? 'tableau' : typeof rows[0], lu: rows.slice(0, 2).map(one) };
  });

  out.proprietes = await step(async () => {
    const names = [P.number, 'scope', 'status', ...(s?.importProperties || []).map((p) => p.name), ...(s?.projectFields || []).map((p) => p.name)];
    const res = {};
    for (const name of new Set(names)) res[name] = await propertyIdents(name);
    return res;
  });
  out.valeurs_fixes = await step(async () => {
    const res = { status: (await closedValues(STATUS_IDENT)).map((v) => v.title) };
    for (const { name } of s?.importProperties || []) {
      for (const { ident } of await propertyIdents(name)) res[ident] = (await closedValues(ident)).map((v) => v.title);
    }
    return res;
  });

  const graph = await step(queryNumbers);
  out.pr_number_en_base = graph.erreur ? graph : { blocs: graph.present.size, numeros_lus: graph.numbers.size, exemples: [...graph.numbers].slice(0, 3) };

  out.noeuds = await step(async () => {
    const nodes = await getProjectNodes(graph.present ? [...graph.present] : []);
    const first = nodes.find((n) => n.number !== null) || nodes[0];
    let brut;
    if (first) {
      const block = await logseq.Editor.getBlock(first.uuid);
      brut = { cles_bloc: Object.keys(block || {}), getBlockProperties: await logseq.Editor.getBlockProperties(first.uuid) };
    }
    return { total: nodes.length, avec_numero: nodes.filter((n) => n.number !== null).length, exemple: first && { titre: first.title, numero: first.number, props: first.props }, exemple_brut: brut };
  });

  out.exclusion = await step(async () => sample([...(await runExclusionQuery(raw.excludeQuery || ''))]));

  if (s) {
    out.github = await step(async () => {
      const { issues, pulls } = await fetchAll(s.repo, s.token);
      return { issues_et_pr: issues.length, pr: pulls.length };
    });
    if (s.projectNumber) {
      out.project = await step(async () => {
        const p = await fetchProject(s.token, s.repo.split('/')[0], s.projectNumber, s.repo);
        const fields = {};
        for (const [name, f] of p.fields) fields[name] = f.options?.length ? f.options.map((o) => o.name) : f.dataType;
        const [n, item] = [...p.items].find(([, it]) => it.values.size > 1) || [...p.items][0] || [];
        return { champs: fields, elements: p.items.size, exemple: n && { numero: n, valeurs: Object.fromEntries(item.values) } };
      });
    } else {
      out.project = 'numéro de Project non renseigné : champs du Project ignorés';
    }
  }
  return out;
}

export async function runDiagnostic() {
  const report = await collectDiagnostic();
  const json = JSON.stringify(report, null, 2);
  console.log('[github-sync] diagnostic', report);
  let page = await logseq.Editor.getPage(PAGE).catch(() => null);
  if (page) {
    for (const b of (await logseq.Editor.getPageBlocksTree(PAGE).catch(() => [])) || []) {
      await logseq.Editor.removeBlock(b.uuid).catch(() => {});
    }
  } else {
    page = await logseq.Editor.createPage(PAGE, {}, { redirect: false });
  }
  await logseq.Editor.appendBlockInPage(page.uuid || PAGE, `Diagnostic du ${new Date().toLocaleString('fr-FR')} : copier le bloc ci-dessous et l'envoyer à Claude.`);
  await logseq.Editor.appendBlockInPage(page.uuid || PAGE, '```json\n' + json + '\n```');
  await logseq.UI.showMsg(`Diagnostic écrit dans la page « ${PAGE} ».`, 'success');
  return report;
}
