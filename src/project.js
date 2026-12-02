// Champs d'un GitHub Project (v2), via GraphQL : seule API qui les expose.

import { GithubApiError } from './github.js';

async function graphql(token, query, variables) {
  let res;
  try {
    res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    throw new GithubApiError('Erreur réseau (GraphQL).', 'network');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.errors?.length) {
    const msg = data?.errors?.map((e) => e.message).join(' ; ') || data?.message || `HTTP ${res.status}`;
    throw new GithubApiError(`GitHub Project : ${msg}`, 'project', res.status);
  }
  return data.data;
}

const FIELDS = `
  fields(first: 50) { nodes {
    ... on ProjectV2FieldCommon { id name dataType }
    ... on ProjectV2SingleSelectField { id name dataType options { id name } }
  } }`;

const VALUES = `
  fieldValues(first: 30) { nodes {
    ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
    ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } }
    ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } }
    ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }
  } }`;

const QUERY = `query($login: String!, $number: Int!, $after: String) {
  repositoryOwner(login: $login) { ... on ProjectV2Owner { projectV2(number: $number) {
    id
    ${FIELDS}
    items(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        content {
          ... on Issue { number repository { nameWithOwner } }
          ... on PullRequest { number repository { nameWithOwner } }
        }
        ${VALUES}
      }
    }
  } } }
}`;

function valueOf(v) {
  if (v.name !== undefined) return v.name;
  if (v.date !== undefined) return v.date;
  if (v.text !== undefined) return v.text;
  if (v.number !== undefined && v.number !== null) return String(v.number);
  return '';
}

// { id, fields: Map nom → {id, dataType, options}, items: Map numéro → {id, values: Map nom → texte} }
export async function fetchProject(token, owner, number, repo) {
  let after = null;
  let project = null;
  const items = new Map();
  do {
    const data = await graphql(token, QUERY, { login: owner, number, after });
    const p = data?.repositoryOwner?.projectV2;
    if (!p) throw new GithubApiError(`Project ${owner}/${number} introuvable (token sans accès aux Projects ?)`, 'project');
    if (!project) {
      project = { id: p.id, fields: new Map() };
      for (const f of p.fields.nodes) if (f?.name) project.fields.set(f.name, { id: f.id, dataType: f.dataType, options: f.options || [] });
    }
    for (const node of p.items.nodes) {
      const c = node.content;
      if (!c?.number || c.repository?.nameWithOwner?.toLowerCase() !== repo.toLowerCase()) continue;
      const values = new Map();
      for (const v of node.fieldValues.nodes) if (v?.field?.name) values.set(v.field.name, valueOf(v));
      items.set(c.number, { id: node.id, values });
    }
    after = p.items.pageInfo.hasNextPage ? p.items.pageInfo.endCursor : null;
  } while (after);
  return { ...project, items };
}

export async function addItem(token, projectId, contentId) {
  const data = await graphql(token, `mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: {projectId: $p, contentId: $c}) { item { id } } }`, { p: projectId, c: contentId });
  return data.addProjectV2ItemById.item.id;
}

// Valeur texte → valeur GraphQL selon le type du champ. Vide = effacer.
export function toFieldValue(field, text) {
  if (field.dataType === 'SINGLE_SELECT') {
    const opt = field.options.find((o) => o.name.toLowerCase() === text.toLowerCase());
    if (!opt) throw new Error(`« ${text} » n'est pas une option (${field.options.map((o) => o.name).join(', ')})`);
    return { singleSelectOptionId: opt.id };
  }
  if (field.dataType === 'DATE') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`date attendue au format AAAA-MM-JJ : « ${text} »`);
    return { date: text };
  }
  if (field.dataType === 'NUMBER') {
    const n = Number(text);
    if (!Number.isFinite(n)) throw new Error(`nombre attendu : « ${text} »`);
    return { number: n };
  }
  if (field.dataType === 'TEXT') return { text };
  throw new Error(`type de champ non géré : ${field.dataType}`);
}

export async function setFieldValue(token, projectId, itemId, field, text) {
  if (!text) {
    await graphql(token, `mutation($p: ID!, $i: ID!, $f: ID!) { clearProjectV2ItemFieldValue(input: {projectId: $p, itemId: $i, fieldId: $f}) { projectV2Item { id } } }`,
      { p: projectId, i: itemId, f: field.id });
    return;
  }
  await graphql(token, `mutation($p: ID!, $i: ID!, $f: ID!, $v: ProjectV2FieldValue!) { updateProjectV2ItemFieldValue(input: {projectId: $p, itemId: $i, fieldId: $f, value: $v}) { projectV2Item { id } } }`,
    { p: projectId, i: itemId, f: field.id, v: toFieldValue(field, text) });
}
