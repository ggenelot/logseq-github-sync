// Client GitHub REST minimal (fetch natif).
// Écritures possibles : PATCH issue (titre, corps, état), labels niveau:*, sous-issues,
// création d'issue, de branche et de PR. Jamais de merge.

export class GithubApiError extends Error {
  constructor(message, kind, status) {
    super(message);
    this.name = 'GithubApiError';
    this.kind = kind;
    this.status = status;
  }
}

const API = 'https://api.github.com';

async function request(url, token, init = {}) {
  let res;
  try {
    res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  } catch {
    throw new GithubApiError("Erreur réseau lors de l'appel à GitHub (hors-ligne ?).", 'network');
  }
  if (res.status === 401 || res.status === 403) {
    throw new GithubApiError(
      'Accès GitHub refusé : le token doit avoir Issues, Pull requests et Contents en lecture et écriture sur ce dépôt.',
      'unauthorized', res.status,
    );
  }
  if (res.status === 404) throw new GithubApiError(`Introuvable ou inaccessible avec ce token : ${url}`, 'not-found', 404);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const detail = data?.errors?.[0]?.message || data?.message || `HTTP ${res.status}`;
    throw new GithubApiError(`Erreur GitHub : ${detail}`, 'unknown', res.status);
  }
  return res;
}

function nextLink(header) {
  for (const part of (header || '').split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (m) return m[1];
  }
  return null;
}

async function paginate(path, token) {
  const out = [];
  let url = path;
  while (url) {
    const res = await request(url, token);
    out.push(...(await res.json()));
    url = nextLink(res.headers.get('Link'));
  }
  return out;
}

// /issues renvoie issues et PR ; /pulls complète les PR (branche, merge).
export async function fetchAll(repo, token) {
  const [issues, pulls] = await Promise.all([
    paginate(`/repos/${repo}/issues?state=all&per_page=100`, token),
    paginate(`/repos/${repo}/pulls?state=all&per_page=100`, token),
  ]);
  return { issues, pulls };
}

export async function updateIssue(repo, token, number, patch) {
  await request(`/repos/${repo}/issues/${number}`, token, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function addSubIssue(repo, token, parentNumber, childId) {
  await request(`/repos/${repo}/issues/${parentNumber}/sub_issues`, token, {
    method: 'POST',
    body: JSON.stringify({ sub_issue_id: childId, replace_parent: true }),
  });
}

export async function removeSubIssue(repo, token, parentNumber, childId) {
  await request(`/repos/${repo}/issues/${parentNumber}/sub_issue`, token, {
    method: 'DELETE',
    body: JSON.stringify({ sub_issue_id: childId }),
  });
}

export async function addLabels(repo, token, number, labels) {
  await request(`/repos/${repo}/issues/${number}/labels`, token, { method: 'POST', body: JSON.stringify({ labels }) });
}

export async function removeLabel(repo, token, number, label) {
  try {
    await request(`/repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`, token, { method: 'DELETE' });
  } catch (err) {
    if (!(err instanceof GithubApiError && err.kind === 'not-found')) throw err;
  }
}

export async function createIssue(repo, token, { title, body }) {
  const res = await request(`/repos/${repo}/issues`, token, {
    method: 'POST',
    body: JSON.stringify({ title, body: body || '' }),
  });
  return res.json();
}

// Crée `branch` depuis `base` avec un commit vide : GitHub refuse une PR sans commit d'avance.
// Si la branche existe déjà, elle est réutilisée telle quelle.
export async function ensureBranch(repo, token, branch, base) {
  try {
    await request(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, token);
    return false;
  } catch (err) {
    if (!(err instanceof GithubApiError && err.kind === 'not-found')) throw err;
  }
  const ref = await (await request(`/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`, token)).json();
  const baseSha = ref.object.sha;
  const baseCommit = await (await request(`/repos/${repo}/git/commits/${baseSha}`, token)).json();
  const commit = await (await request(`/repos/${repo}/git/commits`, token, {
    method: 'POST',
    body: JSON.stringify({ message: `Ouverture de ${branch}`, tree: baseCommit.tree.sha, parents: [baseSha] }),
  })).json();
  await request(`/repos/${repo}/git/refs`, token, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
  });
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// « Not all refs are readable » : GitHub ne voit pas encore la branche qui vient d'être créée.
export async function createPullRequest(repo, token, { title, head, base, body }, attempt = 0) {
  try {
    const res = await request(`/repos/${repo}/pulls`, token, {
      method: 'POST',
      body: JSON.stringify({ title, head, base, body: body || '' }),
    });
    return res.json();
  } catch (err) {
    if (err instanceof GithubApiError && /not all refs are readable/i.test(err.message) && attempt < 3) {
      await sleep(1000 * (attempt + 1));
      return createPullRequest(repo, token, { title, head, base, body }, attempt + 1);
    }
    throw err;
  }
}
