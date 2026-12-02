// Logique pure (sans Logseq ni réseau), testée dans test/plan.test.js.

const CLOSING_RE = /(?:^|[^\w/])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;

export function parseClosingRefs(body) {
  const out = [];
  for (const m of String(body || '').matchAll(CLOSING_RE)) {
    const n = Number(m[1]);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function parentFromUrl(url, repo) {
  const m = String(url || '').match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
  if (!m || m[1].toLowerCase() !== repo.toLowerCase()) return null;
  return Number(m[2]);
}

// Un enregistrement par numéro. Parent : sous-issue pour une issue, premier
// « Closes #n » visant une issue pour une PR.
export function normalizeItems(issues, pulls, repo) {
  const pullByNumber = new Map(pulls.map((p) => [p.number, p]));
  const items = new Map();
  for (const raw of issues) {
    const isPr = Boolean(raw.pull_request);
    const pull = pullByNumber.get(raw.number);
    const merged = Boolean(pull?.merged_at || raw.pull_request?.merged_at);
    items.set(raw.number, {
      number: raw.number,
      id: raw.id,
      kind: isPr ? 'pr' : 'issue',
      title: raw.title || '',
      body: raw.body || '',
      state: merged ? 'merged' : raw.state,
      stateReason: raw.state_reason || '',
      url: raw.html_url,
      updatedAt: raw.updated_at,
      labels: (raw.labels || []).map((l) => (typeof l === 'string' ? l : l.name)),
      milestone: raw.milestone?.title || '',
      branch: pull?.head?.ref || '',
      parent: isPr ? null : parentFromUrl(raw.parent_issue_url, repo),
    });
  }
  for (const item of items.values()) {
    if (item.kind !== 'pr') continue;
    item.parent = parseClosingRefs(item.body).find((n) => items.get(n)?.kind === 'issue') ?? null;
  }
  return items;
}

// Fusion 3 voies. S = dernière valeur synchronisée, L = Logseq, G = GitHub.
export function resolve3(S, L, G) {
  if (L === G) return L === S ? { action: 'noop' } : { action: 'converged', value: G };
  if (L === S) return { action: 'pull', value: G };
  if (G === S) return { action: 'push', value: L };
  return { action: 'conflict' };
}

function normalizeArray(value) {
  if (value === null || value === undefined || value === '') return [];
  return (Array.isArray(value) ? value : [value]).map(String).sort();
}

export function valuesEqual(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = normalizeArray(a);
    const y = normalizeArray(b);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  return String(a ?? '') === String(b ?? '');
}

export function slugify(title) {
  return String(title || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'projet';
}

export function normalizeNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Statut commun : 'open' | 'completed' | 'not_planned'.
export function githubStatus(item) {
  if (item.state === 'open') return 'open';
  if (item.kind === 'pr') return item.state === 'merged' ? 'completed' : 'not_planned';
  return item.stateReason === 'not_planned' ? 'not_planned' : 'completed';
}

export function logseqStatus(status) {
  if (status === 'done') return 'completed';
  if (status === 'canceled' || status === 'cancelled') return 'not_planned';
  return 'open';
}

export const LOGSEQ_STATUS = { completed: 'done', not_planned: 'canceled', open: 'todo' };

export const GITHUB_STATE = {
  completed: { state: 'closed', state_reason: 'completed' },
  not_planned: { state: 'closed', state_reason: 'not_planned' },
  open: { state: 'open' },
};

export const LEVEL_PREFIX = 'niveau:';

export function levelFromLabels(labels) {
  const l = (labels || []).find((x) => x.startsWith(LEVEL_PREFIX));
  return l ? l.slice(LEVEL_PREFIX.length) : '';
}
