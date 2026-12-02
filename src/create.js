// Création d'une issue ou d'une PR GitHub depuis un projet Logseq.

import { GithubApiError, createIssue, createPullRequest, ensureBranch } from './github.js';
import { P, TAG_PR, TAG_PROJECT, addTag, getProjectNodes, readNode, readProp, readRefId, readString, setProp } from './graph.js';
import { slugify } from './plan.js';
import { runExclusionQuery } from './query.js';
import { getSettings } from './settings.js';
import { runSync } from './sync.js';

export async function createFromBlock(uuid, kind) {
  try {
    await create(uuid, kind);
  } catch (err) {
    const msg = err instanceof GithubApiError ? err.message : String(err?.message || err);
    await logseq.UI.showMsg(msg, 'error');
  }
}

async function create(uuid, kind) {
  const s = getSettings();
  if (!s) throw new Error('Renseigne le dépôt et le token dans les réglages du plugin.');
  if (!uuid) throw new Error('Place le curseur dans le bloc du projet.');

  const nodes = await getProjectNodes();
  const node = nodes.find((n) => n.uuid === uuid);
  if (!node) throw new Error(`Ce bloc n'est pas un #${TAG_PROJECT}.`);
  if (node.number !== null) throw new Error(`Ce projet est déjà lié à #${node.number}.`);
  if ((await runExclusionQuery(s.excludeQuery)).has(uuid)) throw new Error("Ce projet est exclu par la requête d'exclusion.");
  if (!node.title) throw new Error('Le projet doit avoir un titre.');

  const parentId = readRefId(readProp(node.props, P.parent));
  const parent = parentId != null ? nodes.find((n) => n.id === parentId) : null;
  if (parentId != null && parent?.number == null) throw new Error("Le projet parent n'a pas encore d'issue GitHub.");

  let body = readString(node.props, P.body);
  let created;
  if (kind === 'pr') {
    // Le lien PR → issue passe par le corps.
    if (parent && !new RegExp(`#${parent.number}\\b`).test(body)) body = `${body}\n\nCloses #${parent.number}`.trim();
    const branch = slugify(node.title);
    await ensureBranch(s.repo, s.token, branch, s.baseBranch);
    created = await createPullRequest(s.repo, s.token, { title: node.title, head: branch, base: s.baseBranch, body });
    await addTag(uuid, TAG_PR).catch(() => {});
  } else {
    created = await createIssue(s.repo, s.token, { title: node.title, body });
  }

  const fresh = await readNode(uuid);
  await setProp(fresh, P.number, created.number);
  await setProp(fresh, P.titleSynced, node.title);
  await setProp(fresh, P.body, body);
  await setProp(fresh, P.bodySynced, body);
  await logseq.UI.showMsg(`${kind === 'pr' ? 'PR' : 'Issue'} #${created.number} créée.`, 'success');
  await runSync({ quiet: true });
}
