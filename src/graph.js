// Lecture et écriture du graphe Logseq (graphe DB uniquement).
//
// Une propriété créée par un autre plugin (logseq-myst, logseq-pr-sync) porte un ident
// namespacé sous l'id de ce plugin. Écrire par nom en clair en créerait une seconde,
// invisible pour l'autre : on lit en ignorant le namespace, on écrit via l'ident existant.

import { normalizeNumber, valuesEqual } from './plan.js';

export const TAG_PROJECT = 'projet';
export const TAG_PR = 'PR';

export const P = {
  number: 'pr-number',
  type: 'pr-type',
  state: 'pr-state',
  url: 'pr-url',
  updatedAt: 'pr-updated-at',
  labels: 'pr-labels',
  branch: 'pr-branch',
  milestone: 'pr-milestone',
  body: 'pr-body',
  bodySynced: 'pr-body-synced',
  titleSynced: 'titre-synced',
  parent: 'projet-parent',
  parentSynced: 'projet-parent-synced',
  statusSynced: 'statut-synced',
  projectStatusSynced: 'statut-project-synced',
  status: 'sync-status',
  error: 'sync-error',
  lastSyncedAt: 'last-synced-at',
};

const hidden = (type, cardinality = 'one') => ({ type, cardinality, hide: true, public: true });

const SCHEMA = {
  [P.number]: { type: 'number', cardinality: 'one', hide: false, public: true },
  [P.type]: hidden('default'),
  [P.state]: hidden('default'),
  [P.url]: hidden('url'),
  [P.updatedAt]: hidden('default'),
  [P.labels]: hidden('default', 'many'),
  [P.branch]: hidden('default'),
  [P.milestone]: hidden('default'),
  [P.body]: hidden('default'),
  [P.bodySynced]: hidden('default'),
  [P.titleSynced]: hidden('default'),
  [P.parent]: { type: 'node', cardinality: 'one', hide: false, public: true },
  [P.parentSynced]: hidden('default'),
  [P.statusSynced]: hidden('default'),
  [P.projectStatusSynced]: hidden('default'),
  [P.status]: hidden('default'),
  [P.error]: hidden('default'),
  [P.lastSyncedAt]: hidden('default'),
};

// Ne recrée jamais une propriété existante : upsertProperty réécrirait `hide`,
// que l'utilisateur a pu changer à la main.
// `extra` : propriétés des champs du Project (texte visible) et leurs baselines (cachées).
export async function ensureSchema(extra = []) {
  const all = { ...SCHEMA };
  for (const name of extra) all[name] = name.endsWith('-synced') ? hidden('default') : { type: 'default', cardinality: 'one', hide: false, public: true };
  for (const [name, schema] of Object.entries(all)) {
    const exists = await logseq.Editor.getProperty(name).catch(() => null);
    if (exists) continue;
    try {
      await logseq.Editor.upsertProperty(name, schema);
    } catch (err) {
      console.warn(`[github-sync] upsertProperty("${name}") a échoué`, err);
    }
  }
}

const stripNamespace = (key) => key.replace(/^:[^/]+\//, '');

export function readProp(props, name) {
  for (const [k, v] of Object.entries(props || {})) {
    if (stripNamespace(k) === name) return v;
  }
  return undefined;
}

export function readString(props, name) {
  const v = readProp(props, name);
  if (v === null || v === undefined) return '';
  return String(Array.isArray(v) ? v[0] ?? '' : v);
}

// Valeur d'une propriété de type nœud : id numérique, {id}, {db/id} ou tableau.
export function readRefId(value) {
  const v = Array.isArray(value) ? value[0] : value;
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') return v.id ?? v['db/id'] ?? v[':db/id'] ?? null;
  return null;
}

// Titre sans les tags (#projet, #[[...]]).
const TAG_TOKEN_RE = /(^|\s)#(\[\[[^\]]*\]\]|[^\s#]+)/g;

export function cleanTitle(content) {
  return String(content || '').replace(TAG_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function retitle(content, title) {
  const tags = [...String(content || '').matchAll(TAG_TOKEN_RE)].map((m) => `#${m[2]}`);
  return [title, ...tags].join(' ').trim();
}

const blockContent = (block) => block?.title ?? block?.content ?? '';

// getTagObjects(nom) cherche une *page* de ce nom : si la page « projet » n'est pas la
// classe, Logseq répond « Not a tag ». Avec l'uuid de la classe, pas d'ambiguïté.
export async function tagObjects(tag) {
  try {
    return (await logseq.Editor.getTagObjects(await findTagUuid(tag))) || [];
  } catch (err) {
    console.warn(`[github-sync] getTagObjects("${tag}") a échoué`, err);
    return [];
  }
}

// Tous les nœuds #projet et #PR (on ne suppose pas que #projet remonte son sous-tag).
// Blocs taggés par la classe (Datalog sur l'uuid de la classe : getTagObjects(nom)
// peut ne rien renvoyer sur un graphe où le nom est ambigu).
export async function classMembers(tag) {
  let classUuid;
  try {
    classUuid = await findTagUuid(tag);
  } catch {
    return [];
  }
  const rows = await q(`[:find ?u :where [?c :block/uuid #uuid ${edn(classUuid)}] [?b :block/tags ?c] [?b :block/uuid ?u]]`);
  return rows.map((r) => String(one(r)));
}

// Nœuds #projet et #PR, plus `extraUuids` (blocs qui portent un pr-number).
export async function getProjectNodes(extraUuids = []) {
  const uuids = [
    ...(await classMembers(TAG_PROJECT)),
    ...(await classMembers(TAG_PR)),
    ...(await tagObjects(TAG_PROJECT)).map((b) => b?.uuid),
    ...(await tagObjects(TAG_PR)).map((b) => b?.uuid),
    ...extraUuids,
  ];
  const nodes = [];
  for (const uuid of new Set(uuids.filter(Boolean).map(String))) {
    const block = await logseq.Editor.getBlock(uuid).catch(() => null);
    if (block) nodes.push(await readNode(block));
  }
  return nodes;
}

const VALUE_KEYS = ['value', 'content', 'logseq.property/value', ':logseq.property/value', 'property.value/content', ':property.value/content'];

function numberFromObject(o) {
  for (const k of VALUE_KEYS) {
    const n = normalizeNumber(o?.[k]);
    if (n !== null) return n;
  }
  return null;
}

// pr-number tel que renvoyé par l'API : nombre, texte, ou entité valeur ({id}).
// Un id d'entité n'est jamais pris pour un numéro.
export async function readNumber(raw) {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object') return normalizeNumber(v);
  const direct = numberFromObject(v);
  if (direct !== null) return direct;
  const id = v.id ?? v['db/id'] ?? v[':db/id'];
  if (id == null) return null;
  const block = await logseq.Editor.getBlock(id).catch(() => null);
  return numberFromObject(block) ?? normalizeNumber(block?.title);
}

// Une valeur texte ou nombre peut revenir comme entité ({id}) : on la remplace par son
// contenu (:logseq.property/value) ou, pour un bloc valeur, son titre. Les références à
// des nœuds (projet-parent) ne sont pas des blocs valeur et restent telles quelles.
async function resolveValueEntities(props) {
  const idOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v.id ?? v['db/id'] ?? null : null);
  const ids = [...new Set(Object.values(props).flatMap((v) => (Array.isArray(v) ? v : [v])).map(idOf).filter((x) => Number.isInteger(x)))];
  if (!ids.length) return props;
  const ground = `[(ground [${ids.join(' ')}]) [?e ...]]`;
  const resolved = new Map();
  for (const [e, c] of await q(`[:find ?e ?c :where ${ground} [?e :logseq.property/value ?c]]`)) resolved.set(Number(e?.id ?? e), c);
  for (const [e, t] of await q(`[:find ?e ?t :where ${ground} [?e :logseq.property/created-from-property _] [?e :block/title ?t]]`)) {
    if (!resolved.has(Number(e?.id ?? e))) resolved.set(Number(e?.id ?? e), t);
  }
  const map = (v) => (resolved.has(idOf(v)) ? resolved.get(idOf(v)) : v);
  const out = {};
  for (const [k, v] of Object.entries(props)) out[k] = Array.isArray(v) ? v.map(map) : map(v);
  return out;
}

export async function readNode(blockOrUuid) {
  const block = typeof blockOrUuid === 'string' ? await logseq.Editor.getBlock(blockOrUuid) : blockOrUuid;
  const props = await resolveValueEntities((await logseq.Editor.getBlockProperties(block.uuid)) ?? {});
  const content = blockContent(block);
  return {
    uuid: block.uuid,
    id: block.id,
    content,
    title: cleanTitle(content),
    props,
    number: await readNumber(readProp(props, P.number)),
    hasNumberProp: readProp(props, P.number) !== undefined,
  };
}

async function writeKey(name) {
  const prop = await logseq.Editor.getProperty(name).catch(() => null);
  return prop?.ident || name;
}

// Seul point d'écriture de propriété : jamais sans comparaison préalable.
export async function setProp(node, name, value) {
  if (valuesEqual(readProp(node.props, name), value)) return false;
  const key = await writeKey(name);
  if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
    if (readProp(node.props, name) === undefined) return false;
    await logseq.Editor.removeBlockProperty(node.uuid, key);
  } else {
    await logseq.Editor.upsertBlockProperty(node.uuid, key, value);
  }
  return true;
}

export async function setParentRef(node, parentId) {
  if (readRefId(readProp(node.props, P.parent)) === parentId) return false;
  const key = await writeKey(P.parent);
  if (parentId == null) await logseq.Editor.removeBlockProperty(node.uuid, key);
  else await logseq.Editor.upsertBlockProperty(node.uuid, key, parentId);
  return true;
}

export async function setTitle(node, title) {
  if (node.title === title) return false;
  await logseq.Editor.updateBlock(node.uuid, retitle(node.content, title));
  return true;
}

// Tag = classe (bloc taggé #Tag). getPage(nom) peut renvoyer une page homonyme
// qui n'est pas une classe (« Not a tag »), d'où la recherche par classe.
export async function findTagUuid(tag) {
  const rows = await logseq.DB.datascriptQuery(
    '[:find ?u ?t ?i :where [?tag :db/ident :logseq.class/Tag] [?c :block/tags ?tag] [?c :block/title ?t] [?c :block/uuid ?u] [(get-else $ ?c :db/ident :none) ?i]]',
  );
  const hits = (rows || []).filter(([, t]) => String(t).toLowerCase() === tag.toLowerCase());
  const hit = hits.find(([, , i]) => String(i).includes('user.class')) || hits[0];
  if (!hit) throw new Error(`Tag #${tag} introuvable dans le graphe.`);
  return String(hit[0]);
}

export async function addTag(uuid, tag) {
  await logseq.Editor.addBlockTag(uuid, await findTagUuid(tag));
}

// Bloc créé puis taggé ; si le tag échoue, le bloc est supprimé (sinon il serait
// réimporté à chaque passage).
export async function createNode(pageName, title, tagUuids) {
  let page = await logseq.Editor.getPage(pageName).catch(() => null);
  if (!page) page = await logseq.Editor.createPage(pageName, {}, { redirect: false });
  const block = await logseq.Editor.appendBlockInPage(page.uuid || pageName, title);
  try {
    for (const tagUuid of tagUuids) await logseq.Editor.addBlockTag(block.uuid, tagUuid);
  } catch (err) {
    await logseq.Editor.removeBlock(block.uuid).catch(() => {});
    throw err;
  }
  return block;
}

const edn = (str) => JSON.stringify(String(str));
const kw = (ident) => `:${String(ident).replace(/^:/, '')}`;
const bare = (ident) => String(ident).replace(/^:/, '');

// Une requête à une seule variable (:find ?x) peut revenir aplatie (['a', 'b'])
// ou en tuples ([['a'], ['b']]) selon la version de Logseq.
export const one = (row) => (Array.isArray(row) ? row[0] : row);

export async function q(query) {
  try {
    return (await logseq.DB.datascriptQuery(query)) || [];
  } catch (err) {
    console.warn('[github-sync] requête refusée', query, err);
    return [];
  }
}

// Idents de toutes les propriétés portant ce nom (une par plugin qui l'a créée).
export async function propertyIdents(name) {
  const rows = await q(`[:find ?i ?card :where [?p :block/title ${edn(name)}] [?p :logseq.property/type _] [?p :db/ident ?i] [?p :db/cardinality ?card]]`);
  return rows.map(([i, card]) => ({ ident: kw(i), many: String(card).includes('many') }));
}

// pr-number de tous les blocs du graphe, taggés ou non, lu dans la base : la valeur
// d'une propriété nombre est une entité (:property.value/content).
// Renvoie { numbers: Map uuid → numéro, present: Set des uuid qui ont un pr-number }.
export async function queryNumbers() {
  const out = new Map();
  const present = new Set();
  for (const { ident } of await propertyIdents(P.number)) {
    for (const r of await q(`[:find ?u :where [?b ${ident} _] [?b :block/uuid ?u]]`)) present.add(String(one(r)));
    // Selon la version de Logseq, le contenu est sous :logseq.property/value ou :property.value/content.
    for (const attr of [':logseq.property/value', ':property.value/content']) {
      for (const [u, c] of await q(`[:find ?u ?c :where [?b ${ident} ?v] [?b :block/uuid ?u] [?v ${attr} ?c]]`)) {
        const n = normalizeNumber(c);
        if (n !== null) out.set(String(u), n);
      }
    }
  }
  return { numbers: out, present };
}

// Valeurs fixes d'une propriété : [{ id, uuid, title, ident }].
export async function closedValues(ident) {
  const rows = await q(`[:find ?v ?u ?t ?i :where [?p :db/ident ${kw(ident)}] [?v :block/closed-value-property ?p] [?v :block/uuid ?u] [?v :block/title ?t] [(get-else $ ?v :db/ident :none) ?i]]`);
  return rows.map(([id, u, t, i]) => ({ id: id?.id ?? id, uuid: String(u), title: String(t), ident: bare(i) }));
}

// Titres des valeurs (ref) d'une propriété sur un bloc.
async function readRefTitles(uuid, ident) {
  const rows = await q(`[:find ?t :where [?b :block/uuid #uuid ${edn(uuid)}] [?b ${kw(ident)} ?v] [?v :block/title ?t]]`);
  return rows.map((r) => String(one(r)));
}

// Écrit une valeur fixe. La forme attendue par l'API n'étant pas documentée, on essaie
// id, uuid puis titre, et on garde la première que la base relit correctement.
export async function setClosedValue(uuid, ident, value, many = false) {
  const current = await readRefTitles(uuid, ident);
  if (current.length === 1 && current[0] === value.title) return false;
  for (const form of [value.id, value.uuid, value.title]) {
    if (form == null) continue;
    try {
      await logseq.Editor.upsertBlockProperty(uuid, kw(ident), many ? [form] : form);
    } catch (err) {
      console.warn('[github-sync] forme refusée', ident, form, err);
      continue;
    }
    if ((await readRefTitles(uuid, ident)).includes(value.title)) return true;
  }
  throw new Error(`impossible d'écrire ${value.title}`);
}

async function userPropertyIdent(name) {
  const props = await propertyIdents(name);
  if (!props.length) throw new Error('propriété introuvable');
  return props.find((p) => p.ident.startsWith(':user.')) || props[0];
}

export async function hasUserProperty(uuid, name) {
  const { ident } = await userPropertyIdent(name);
  return (await q(`[:find ?v :where [?b :block/uuid #uuid ${edn(uuid)}] [?b ${ident} ?v]]`)).length > 0;
}

// Propriété de l'utilisateur par son nom affiché, par ex. « scope:: thèse ».
export async function setUserProperty(uuid, name, value) {
  const { ident, many } = await userPropertyIdent(name);
  const closed = await closedValues(ident);
  if (!closed.length) {
    await logseq.Editor.upsertBlockProperty(uuid, ident, value);
    return;
  }
  const hit = closed.find((c) => c.title === value);
  if (!hit) throw new Error(`valeur absente de ${closed.map((c) => c.title).join(', ')}`);
  await setClosedValue(uuid, ident, hit, many);
}

export const STATUS_IDENT = ':logseq.property/status';

// Statut natif de chaque bloc : Map uuid → 'todo' | 'doing' | 'done' | 'canceled' | ...
export async function readStatuses() {
  const rows = await q(`[:find ?u ?i :where [?b ${STATUS_IDENT} ?s] [?s :db/ident ?i] [?b :block/uuid ?u]]`);
  return new Map(rows.map(([u, i]) => [String(u), bare(i).replace('logseq.property/status.', '')]));
}

// ---- Dates : propriété de type date = référence à une page de journal ----

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const dayToIso = (d) => { const s = String(d); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`; };

async function identOf(name) {
  const prop = await resolveProperty(name);
  if (prop) return prop.ident;
  const own = await logseq.Editor.getProperty(name).catch(() => null);
  return own?.ident ? kw(own.ident) : null;
}

// Date d'un bloc (AAAA-MM-JJ), lue dans la base : '' si absente.
export async function readDate(uuid, name) {
  const ident = await identOf(name);
  if (!ident) return '';
  const rows = await q(`[:find ?d :where [?b :block/uuid #uuid ${edn(uuid)}] [?b ${ident} ?j] [?j :block/journal-day ?d]]`);
  return rows.length ? dayToIso(one(rows[0])) : '';
}

// id de la page de journal du jour, créée si besoin.
async function journalId(iso) {
  const day = iso.replaceAll('-', '');
  const find = async () => one((await q(`[:find ?e :where [?e :block/journal-day ${day}]]`))[0]);
  let id = await find();
  if (id == null) {
    const page = await logseq.Editor.createJournalPage(iso);
    id = page?.id ?? (await find());
  }
  if (id == null) throw new Error(`page de journal ${iso} introuvable`);
  return id?.id ?? id;
}

export async function setDate(uuid, name, iso) {
  if ((await readDate(uuid, name)) === iso) return false;
  const ident = await identOf(name);
  if (!iso) {
    await logseq.Editor.removeBlockProperty(uuid, ident || name);
    return true;
  }
  if (!ISO_RE.test(iso)) throw new Error(`date invalide : ${iso}`);
  await logseq.Editor.upsertBlockProperty(uuid, ident || name, await journalId(iso));
  return true;
}

// Propriété `name` de type date. Logseq interdit de changer le type d'une propriété
// qui a des valeurs : on relit les valeurs texte, on recrée la propriété en date et on
// les réécrit. Une valeur non réécrite perd sa baseline (`name-synced`) : la sync
// suivante la reprendra du Project au lieu d'y envoyer un vide.
export async function ensureDateProperty(name) {
  const prop = await logseq.Editor.getProperty(name).catch(() => null);
  const type = prop?.type ?? prop?.schema?.type;
  if (type === 'date') return { migrated: 0, lost: 0 };
  const schema = { type: 'date', cardinality: 'one', hide: false, public: true };
  if (!prop) {
    await logseq.Editor.upsertProperty(name, schema);
    return { migrated: 0, lost: 0 };
  }
  const ident = kw(prop.ident);
  const old = await q(`[:find ?u ?t :where [?b ${ident} ?v] [?b :block/uuid ?u] [?v :block/title ?t]]`);
  const used = await q(`[:find ?b :where [?b ${ident} _]]`);
  if (!used.length) {
    await logseq.Editor.upsertProperty(name, schema); // sans valeur, le type peut changer
    return { migrated: 0, lost: 0 };
  }
  await logseq.Editor.removeProperty(name);
  await logseq.Editor.upsertProperty(name, schema);
  let migrated = 0;
  let lost = 0;
  for (const [u, t] of old) {
    const iso = String(t).trim();
    try {
      if (!ISO_RE.test(iso)) throw new Error('pas une date');
      await setDate(String(u), name, iso);
      migrated++;
    } catch {
      lost++;
      await logseq.Editor.removeBlockProperty(String(u), await writeKey(`${name}-synced`)).catch(() => {});
    }
  }
  return { migrated, lost };
}

// ---- Propriétés de l'utilisateur (ex. rôle, de type nœud) ----

const OWN_NS = 'plugin.property.logseq-github-sync/';

// Propriété Logseq portant ce nom. Celle de l'utilisateur (user.property/…) passe
// avant celle du plugin : un réglage « rôle:: Domaine » vise la propriété rôle existante.
export async function resolveProperty(name) {
  const rows = await q(`[:find ?i ?ty ?card :where [?p :block/title ${edn(name)}] [?p :logseq.property/type ?ty] [?p :db/ident ?i] [?p :db/cardinality ?card]]`);
  const list = rows.map(([i, ty, card]) => ({ ident: kw(i), type: bare(ty), many: String(card).includes('many'), own: kw(i).startsWith(`:${OWN_NS}`) }));
  return list.find((p) => p.ident.startsWith(':user.property/')) || list.find((p) => p.own) || list.find((p) => !p.ident.startsWith(':logseq.')) || null;
}

const REF_TYPES = new Set(['node', 'page', 'default']);

// Valeur affichée d'une propriété non gérée par le plugin : titre de la page ou du
// bloc pointé, date AAAA-MM-JJ, '' si absente.
export async function readUserValue(uuid, prop) {
  if (prop.type === 'date') return readDate(uuid, prop.title || prop.name);
  if (!REF_TYPES.has(prop.type)) throw new Error(`type ${prop.type} non géré`);
  return (await readRefTitles(uuid, prop.ident))[0] || '';
}

async function propertyClasses(ident) {
  return (await q(`[:find ?u :where [?p :db/ident ${ident}] [?p :logseq.property/classes ?c] [?c :block/uuid ?u]]`)).map((r) => String(one(r)));
}

// Page de ce titre (insensible à la casse), de préférence taggée par une classe de la
// propriété ; créée (et taggée) si absente.
async function pageIdFor(prop, title) {
  const classes = await propertyClasses(prop.ident);
  const name = edn(title.toLowerCase());
  const rows = await q(`[:find ?e ?u :where [?e :block/name ${name}] [?e :block/uuid ?u]]`);
  for (const [id, u] of rows) {
    if (!classes.length) return id?.id ?? id;
    const tagged = await q(`[:find ?c :where [?e :block/uuid #uuid ${edn(String(u))}] [?e :block/tags ?t] [?t :block/uuid ?c]]`);
    if (tagged.some((r) => classes.includes(String(one(r))))) return id?.id ?? id;
  }
  if (rows.length) return rows[0][0]?.id ?? rows[0][0];
  const page = await logseq.Editor.createPage(title, {}, { redirect: false });
  if (!page) throw new Error(`page « ${title} » non créée`);
  for (const c of classes) await logseq.Editor.addBlockTag(page.uuid, c).catch(() => {});
  return page.id;
}

export async function writeUserValue(uuid, prop, value) {
  if ((await readUserValue(uuid, prop)) === value) return false;
  if (prop.type === 'date') return setDate(uuid, prop.title || prop.name, value);
  if (!value) {
    await logseq.Editor.removeBlockProperty(uuid, prop.ident);
    return true;
  }
  const fixed = await closedValues(prop.ident);
  if (fixed.length) {
    const target = fixed.find((v) => v.title.toLowerCase() === value.toLowerCase());
    if (!target) throw new Error(`« ${value} » n'est pas une valeur de ${prop.name}`);
    return setClosedValue(uuid, prop.ident, target, prop.many);
  }
  const id = prop.type === 'default' ? value : await pageIdFor(prop, value);
  await logseq.Editor.upsertBlockProperty(uuid, prop.ident, prop.many ? [id] : id, prop.many ? { reset: true } : {});
  if ((await readUserValue(uuid, prop)).toLowerCase() !== value.toLowerCase()) throw new Error(`${prop.name} non relu après écriture`);
  return true;
}

// Une version précédente créait sa propre propriété homonyme (texte) au lieu
// d'utiliser celle de l'utilisateur. On la supprime, avec les baselines qu'elle a
// laissées : sinon la première sync verrait un changement fictif et enverrait un vide.
export async function dropShadowProperty(name) {
  const own = await logseq.Editor.getProperty(name).catch(() => null);
  if (!own?.ident || !kw(own.ident).startsWith(`:${OWN_NS}`)) return false;
  await logseq.Editor.removeProperty(name);
  const baseline = await logseq.Editor.getProperty(`${name}-synced`).catch(() => null);
  if (baseline?.ident) {
    for (const r of await q(`[:find ?u :where [?b ${kw(baseline.ident)} _] [?b :block/uuid ?u]]`)) {
      await logseq.Editor.removeBlockProperty(String(one(r)), kw(baseline.ident)).catch(() => {});
    }
  }
  return true;
}
