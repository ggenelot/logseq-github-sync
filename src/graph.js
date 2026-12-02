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
  [P.status]: hidden('default'),
  [P.error]: hidden('default'),
  [P.lastSyncedAt]: hidden('default'),
};

// Ne recrée jamais une propriété existante : upsertProperty réécrirait `hide`,
// que l'utilisateur a pu changer à la main.
export async function ensureSchema() {
  for (const [name, schema] of Object.entries(SCHEMA)) {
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

async function tagObjects(tag) {
  try {
    return (await logseq.Editor.getTagObjects(tag)) || [];
  } catch (err) {
    console.warn(`[github-sync] getTagObjects("${tag}") a échoué`, err);
    return [];
  }
}

// Tous les nœuds #projet et #PR (on ne suppose pas que #projet remonte son sous-tag).
export async function getProjectNodes() {
  const blocks = [...(await tagObjects(TAG_PROJECT)), ...(await tagObjects(TAG_PR))];
  const seen = new Set();
  const nodes = [];
  for (const block of blocks) {
    if (!block?.uuid || seen.has(block.uuid)) continue;
    seen.add(block.uuid);
    nodes.push(await readNode(block));
  }
  return nodes;
}

export async function readNode(blockOrUuid) {
  const block = typeof blockOrUuid === 'string' ? await logseq.Editor.getBlock(blockOrUuid) : blockOrUuid;
  const props = (await logseq.Editor.getBlockProperties(block.uuid)) ?? {};
  const content = blockContent(block);
  return {
    uuid: block.uuid,
    id: block.id,
    content,
    title: cleanTitle(content),
    props,
    number: normalizeNumber(readProp(props, P.number)),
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

// Propriété de l'utilisateur (par son nom affiché), par ex. « scope:: thèse ».
// Valeurs fixes (closed values) : on écrit l'entité de la valeur, jamais du texte libre.
export async function setUserProperty(uuid, name, value) {
  const rows = await logseq.DB.datascriptQuery(
    `[:find ?ident ?card :where [?p :block/title ${edn(name)}] [?p :logseq.property/type _] [?p :db/ident ?ident] [?p :db/cardinality ?card]]`,
  );
  if (!rows?.length) throw new Error('propriété introuvable');
  const [ident, card] = rows[0];
  const identStr = String(ident).replace(/^:?/, ':');
  const many = String(card).includes('many');

  const closed = await logseq.DB.datascriptQuery(
    `[:find ?v ?t :where [?p :db/ident ${identStr}] [?v :block/closed-value-property ?p] [?v :block/title ?t]]`,
  );
  let v = value;
  if (closed?.length) {
    const hit = closed.find(([, t]) => String(t) === value);
    if (!hit) throw new Error(`valeur absente de ${closed.map(([, t]) => t).join(', ')}`);
    v = hit[0]?.id ?? hit[0];
  }
  await logseq.Editor.upsertBlockProperty(uuid, identStr, many ? [v] : v);
}
