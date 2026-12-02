// Graphe Logseq minimal en mémoire, pour tester sync et création sans Logseq.

export function makeFakeLogseq(settings = {}) {
  let nextId = 100;
  const blocks = new Map();
  const pages = new Map();
  const registry = new Map();
  const messages = [];

  const page = (name) => {
    const key = name.toLowerCase();
    if (!pages.has(key)) pages.set(key, { uuid: `page-${key}`, id: nextId++, name, blocks: [] });
    return pages.get(key);
  };
  page('projet').isTag = true;
  page('PR').isTag = true;

  const ident = (name) => registry.get(name)?.ident || name;

  const api = {
    blocks,
    messages,
    registry,
    settings,
    addBlock({ title, tags = ['projet'], props = {} }) {
      const uuid = `b-${nextId}`;
      const block = { uuid, id: nextId++, title, tags: new Set(tags.map((t) => t.toLowerCase())), props: { ...props } };
      blocks.set(uuid, block);
      return block;
    },
    // Lecture « humaine » d'une propriété, quel que soit son namespace.
    prop(uuid, name) {
      for (const [k, v] of Object.entries(blocks.get(uuid).props)) if (k.replace(/^:[^/]+\//, '') === name) return v;
      return undefined;
    },
    find(title) {
      return [...blocks.values()].find((b) => b.title.replace(/\s*#\S+/g, '') === title);
    },
    App: { checkCurrentIsDbGraph: async () => true },
    UI: { showMsg: async (msg, level) => { messages.push({ msg, level }); } },
    DB: {
      q: async () => [],
      datascriptQuery: async (q) => {
        if (q.includes(':logseq.class/Tag')) {
          // Une page homonyme non-classe, puis les vraies classes.
          return [['00000002-fake', 'projet', ':none'], ...[...pages.values()].filter((p) => p.isTag).map((p) => [p.uuid, p.name, `:user.class/${p.name}-x`])];
        }
        return api.queryResult ? api.queryResult(q) : [];
      },
    },
    Editor: {
      getTagObjects: async (tag) => [...blocks.values()].filter((b) => b.tags.has(tag.toLowerCase())).map((b) => ({ uuid: b.uuid, id: b.id, title: b.title })),
      getBlock: async (uuid) => { const b = blocks.get(uuid); return b && { uuid: b.uuid, id: b.id, title: b.title }; },
      getBlockProperties: async (uuid) => ({ ...blocks.get(uuid).props }),
      getProperty: async (name) => registry.get(name) || null,
      upsertProperty: async (name, schema) => { registry.set(name, { ident: `:plugin.property.logseq-github-sync/${name}`, schema }); },
      upsertBlockProperty: async (uuid, key, value) => { blocks.get(uuid).props[key] = value; },
      removeBlockProperty: async (uuid, key) => { delete blocks.get(uuid).props[key]; },
      updateBlock: async (uuid, content) => { blocks.get(uuid).title = content; },
      getPage: async (name) => pages.get(name.toLowerCase()) || null,
      createPage: async (name) => page(name),
      appendBlockInPage: async (_page, title) => { const b = api.addBlock({ title, tags: [] }); return { uuid: b.uuid, id: b.id }; },
      removeBlock: async (uuid) => { blocks.delete(uuid); },
      addBlockTag: async (uuid, tagUuid) => {
        const p = [...pages.values()].find((x) => x.uuid === tagUuid && x.isTag);
        if (!p) throw new Error(`Not a tag: ${tagUuid}`);
        blocks.get(uuid).tags.add(p.name.toLowerCase());
      },
      getCurrentBlock: async () => null,
    },
  };
  api.ident = ident;
  return api;
}

// Faux GitHub : issues et PR en mémoire, routes REST utilisées par github.js.
export function makeFakeGithub(repo) {
  const issues = new Map();
  const calls = [];
  let nextNumber = 1;
  let nextId = 5000;

  const add = ({ title, body = '', state = 'open', pr = false, parent = null, labels = [], branch = '', merged = false }) => {
    const number = nextNumber++;
    issues.set(number, { number, id: nextId++, title, body, state, pr, parent, labels, branch, merged });
    return number;
  };
  const toIssue = (i) => ({
    number: i.number, id: i.id, title: i.title, body: i.body, state: i.state,
    html_url: `https://github.com/${repo}/${i.pr ? 'pull' : 'issues'}/${i.number}`,
    updated_at: '2026-12-01T00:00:00Z',
    labels: i.labels.map((name) => ({ name })),
    milestone: null,
    parent_issue_url: i.parent ? `https://api.github.com/repos/${repo}/issues/${i.parent}` : null,
    ...(i.pr ? { pull_request: { merged_at: i.merged ? '2026-11-30T00:00:00Z' : null } } : {}),
  });
  const json = (data, status = 200) => ({
    ok: status < 400, status, headers: { get: () => null }, json: async () => data,
  });

  async function fetch(url, init = {}) {
    const method = init.method || 'GET';
    const path = url.replace('https://api.github.com', '').replace(`/repos/${repo}`, '');
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path, body });
    let m;
    if (method === 'GET' && path.startsWith('/issues?')) return json([...issues.values()].map(toIssue));
    if (method === 'GET' && path.startsWith('/pulls?')) {
      return json([...issues.values()].filter((i) => i.pr).map((i) => ({ number: i.number, head: { ref: i.branch }, merged_at: i.merged ? 'x' : null })));
    }
    if (method === 'PATCH' && (m = path.match(/^\/issues\/(\d+)$/))) {
      Object.assign(issues.get(Number(m[1])), body);
      return json({});
    }
    if (method === 'POST' && (m = path.match(/^\/issues\/(\d+)\/sub_issues$/))) {
      const child = [...issues.values()].find((i) => i.id === body.sub_issue_id);
      child.parent = Number(m[1]);
      return json({});
    }
    if (method === 'DELETE' && (m = path.match(/^\/issues\/(\d+)\/sub_issue$/))) {
      const child = [...issues.values()].find((i) => i.id === body.sub_issue_id);
      child.parent = null;
      return json({});
    }
    if (method === 'POST' && path === '/issues') return json(toIssue(issues.get(add({ title: body.title, body: body.body }))));
    if (method === 'GET' && path.startsWith('/git/ref/heads/')) {
      return path.endsWith('/main') ? json({ object: { sha: 'base' } }) : json({ message: 'Not Found' }, 404);
    }
    if (method === 'GET' && path.startsWith('/git/commits/')) return json({ tree: { sha: 'tree' } });
    if (method === 'POST' && path === '/git/commits') return json({ sha: 'new' });
    if (method === 'POST' && path === '/git/refs') return json({});
    if (method === 'POST' && path === '/pulls') {
      return json(toIssue(issues.get(add({ title: body.title, body: body.body, pr: true, branch: body.head }))));
    }
    return json({ message: `route non simulée ${method} ${path}` }, 500);
  }

  return { issues, calls, add, fetch, writes: () => calls.filter((c) => c.method !== 'GET') };
}
