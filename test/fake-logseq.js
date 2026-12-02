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
    userProps: {},
    // Mode « vrai graphe » : un nombre est stocké comme entité valeur {id}, que
    // getBlockProperties renvoie telle quelle ; seul Datalog donne le contenu.
    refNumbers: false,
    valueAttr: ':logseq.property/value',
    values: new Map(),
    refTexts: false,
    ambiguousTagTitle: true, // graphe réel : page « projet » non-classe
    texts: new Map(),
    valueOf(v) { return v && typeof v === 'object' ? api.values.get(v.id) : v; },
    closed: {
      ':logseq.property/status': ['backlog', 'todo', 'doing', 'done', 'canceled'].map((x, i) => ({ id: 700 + i, uuid: `st-${x}`, title: x[0].toUpperCase() + x.slice(1), ident: `logseq.property/status.${x}` })),
    },
    status(uuid) {
      const id = blocks.get(uuid).props[':logseq.property/status'];
      return api.closed[':logseq.property/status'].find((c) => c.id === id)?.ident.split('.').pop();
    },
    addBlock({ title, tags = ['projet'], props = {} }) {
      const uuid = `b-${nextId}`;
      const block = { uuid, id: nextId++, title, tags: new Set(tags.map((t) => t.toLowerCase())), props: { ...props } };
      blocks.set(uuid, block);
      return block;
    },
    // Lecture « humaine » d'une propriété, quel que soit son namespace.
    prop(uuid, name) {
      for (const [k, v] of Object.entries(blocks.get(uuid).props)) {
        if (k.replace(/^:[^/]+\//, '') !== name) continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && api.texts.has(v.id)) return api.texts.get(v.id);
        if (v && typeof v === 'object' && !Array.isArray(v) && api.values.has(v.id)) return api.values.get(v.id);
        if (typeof v === 'number' && api.journals.has(v) && registry.get(name)?.schema?.type === 'date') return api.isoOf(v);
        return v;
      }
      return undefined;
    },
    journals: new Map(), // id → AAAAMMJJ
    journalOf(iso) {
      const day = Number(iso.replaceAll('-', ''));
      let id = [...api.journals].find(([, d]) => d === day)?.[0];
      if (id == null) { id = nextId++; api.journals.set(id, day); }
      return id;
    },
    isoOf(id) { const d = String(api.journals.get(id)); return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; },
    setDate(uuid, name, iso) { blocks.get(uuid).props[ident(name)] = api.journalOf(iso); },
    page,
    find(title) {
      return [...blocks.values()].find((b) => b.title.replace(/\s*#\S+/g, '') === title);
    },
    App: { checkCurrentIsDbGraph: async () => true, getInfo: async () => ({ version: '2.0.0-fake' }) },
    UI: { showMsg: async (msg, level) => { messages.push({ msg, level }); } },
    DB: {
      q: async () => [],
      datascriptQuery: async (q) => {
        if (api.queryResult) {
          const r = api.queryResult(q);
          if (r !== undefined) return r;
        }
        let m;
        if ((m = q.match(/\(ground \[([\d ]+)\]\)/))) {
          const ids = m[1].split(' ').map(Number);
          if (q.includes(api.valueAttr)) return ids.filter((i) => api.values.has(i)).map((i) => [i, api.values.get(i)]);
          if (q.includes('created-from-property')) return ids.filter((i) => api.texts.has(i)).map((i) => [i, api.texts.get(i)]);
          return [];
        }
        if (q.includes(':logseq.class/Tag')) {
          // Une page homonyme non-classe, puis les vraies classes.
          return [['00000002-fake', 'projet', ':none'], ...[...pages.values()].filter((p) => p.isTag).map((p) => [p.uuid, p.name, `:user.class/${p.name}-x`])];
        }
        if ((m = q.match(/\[\?p :block\/title "([^"]+)"\] \[\?p :logseq\.property\/type \?ty\]/))) {
          const name = m[1];
          return [
            ...[...registry.entries()].filter(([n]) => n === name).map(([, r]) => [r.ident, `:${r.schema?.type || 'default'}`, r.schema?.cardinality === 'many' ? ':db.cardinality/many' : ':db.cardinality/one']),
            ...Object.entries(api.userProps).filter(([, u]) => u.title === name).map(([id, u]) => [id, `:${u.type || 'default'}`, u.many ? ':db.cardinality/many' : ':db.cardinality/one']),
          ];
        }
        if ((m = q.match(/\[\?p :db\/ident (\S+)\] \[\?p :logseq\.property\/classes \?c\]/))) {
          return (api.userProps[m[1]]?.classes || []).map((u) => [u]);
        }
        if ((m = q.match(/^\[:find \?e \?u :where \[\?e :block\/name "([^"]+)"\] \[\?e :block\/uuid \?u\]\]$/))) {
          const pg = pages.get(m[1]);
          return pg ? [[pg.id, pg.uuid]] : [];
        }
        if ((m = q.match(/\[\?e :block\/uuid #uuid "([^"]+)"\] \[\?e :block\/tags \?t\] \[\?t :block\/uuid \?c\]/))) {
          const pg = [...pages.values()].find((x) => x.uuid === m[1]);
          return [...(pg?.tags || [])].map((u) => [u]);
        }
        if ((m = q.match(/\[\?p :block\/title "([^"]+)"\] \[\?p :logseq\.property\/type _\]/))) {
          const name = m[1];
          return [
            ...[...registry.entries()].filter(([n]) => n === name).map(([, r]) => [r.ident, r.schema?.cardinality === 'many' ? ':db.cardinality/many' : ':db.cardinality/one']),
            ...Object.entries(api.userProps).filter(([, u]) => u.title === name).map(([ident, u]) => [ident, u.many ? ':db.cardinality/many' : ':db.cardinality/one']),
          ];
        }
        if ((m = q.match(/\[\?b (\S+) \?v\] \[\?b :block\/uuid \?u\] \[\?v (\S+) \?c\]/))) {
          if (m[2] !== api.valueAttr) return [];
          return [...blocks.values()].filter((b) => b.props[m[1]] !== undefined)
            .map((b) => [b.uuid, api.valueOf(b.props[m[1]])]).filter(([, v]) => typeof v === 'number');
        }
        if ((m = q.match(/\[:find \?u :where \[\?b (\S+) _\] \[\?b :block\/uuid \?u\]\]/))) {
          return [...blocks.values()].filter((b) => b.props[m[1]] !== undefined).map((b) => [b.uuid]);
        }
        if ((m = q.match(/\[\?p :db\/ident (\S+)\] \[\?v :block\/closed-value-property/))) {
          return (api.closed[m[1]] || []).map((c) => [c.id, c.uuid, c.title, c.ident ? `:${c.ident}` : ':none']);
        }
        if ((m = q.match(/\[\?c :block\/uuid #uuid "([^"]+)"\] \[\?b :block\/tags \?c\]/))) {
          if (api.noClassQuery) return [];
          const p = [...pages.values()].find((x) => x.uuid === m[1]);
          return [...blocks.values()].filter((b) => p && b.tags.has(p.name.toLowerCase())).map((b) => [b.uuid]);
        }
        if ((m = q.match(/#uuid "([^"]+)"\] \[\?b (\S+) \?j\] \[\?j :block\/journal-day \?d\]/))) {
          const v = blocks.get(m[1])?.props[m[2]];
          return api.journals.has(v) ? [[api.journals.get(v)]] : [];
        }
        if ((m = q.match(/^\[:find \?e :where \[\?e :block\/journal-day (\d+)\]\]$/))) {
          const id = [...api.journals].find(([, d]) => d === Number(m[1]))?.[0];
          return id == null ? [] : [[id]];
        }
        if ((m = q.match(/^\[:find \?b :where \[\?b (\S+) _\]\]$/))) {
          return [...blocks.values()].filter((b) => b.props[m[1]] !== undefined).map((b) => [b.id]);
        }
        if ((m = q.match(/^\[:find \?u \?t :where \[\?b (\S+) \?v\] \[\?b :block\/uuid \?u\] \[\?v :block\/title \?t\]\]$/))) {
          return [...blocks.values()].filter((b) => typeof b.props[m[1]] === 'string').map((b) => [b.uuid, b.props[m[1]]]);
        }
        if ((m = q.match(/#uuid "([^"]+)"\] \[\?b (\S+) \?v\]\]$/))) {
          const v = blocks.get(m[1])?.props[m[2]];
          return v === undefined ? [] : [[v]];
        }
        if ((m = q.match(/#uuid "([^"]+)"\] \[\?b (\S+) \?v\] \[\?v :block\/title/))) {
          const v = blocks.get(m[1])?.props[m[2]];
          const ids = Array.isArray(v) ? v : v === undefined ? [] : [v];
          return ids.map((id) => (api.closed[m[2]] || []).find((c) => c.id === id) || [...pages.values()].find((x) => x.id === id && { title: x.name }))
            .filter(Boolean).map((c) => [c.title ?? c.name]);
        }
        if (q.includes(':logseq.property/status ?s] [?s :db/ident ?i]')) {
          return [...blocks.values()].filter((b) => b.props[':logseq.property/status'] !== undefined)
            .map((b) => [b.uuid, `:${api.closed[':logseq.property/status'].find((c) => c.id === b.props[':logseq.property/status']).ident}`]);
        }
        return [];
      },
    },
    Editor: {
      // Comme Logseq : un uuid désigne la classe ; un titre désigne une page, et
      // échoue si une page homonyme non-classe existe (api.ambiguousTagTitle).
      getTagObjects: async (tag) => {
        const byUuid = [...pages.values()].find((x) => x.uuid === tag && x.isTag);
        if (!byUuid && api.ambiguousTagTitle) throw new Error('Not a tag');
        const name = (byUuid ? byUuid.name : tag).toLowerCase();
        return [...blocks.values()].filter((b) => b.tags.has(name)).map((b) => ({ uuid: b.uuid, id: b.id, title: b.title }));
      },
      getBlock: async (uuid) => { const b = blocks.get(uuid); return b && { uuid: b.uuid, id: b.id, title: b.title, page: { id: b.page ?? 0 }, children: [] }; },
      getBlockProperties: async (uuid) => ({ ...blocks.get(uuid).props }),
      getProperty: async (name) => { const r = registry.get(name); return r ? { ...r, type: r.schema?.type } : null; },
      removeProperty: async (name) => {
        const r = registry.get(name);
        if (!r) return;
        for (const b of blocks.values()) delete b.props[r.ident];
        registry.delete(name);
      },
      createJournalPage: async (iso) => ({ id: api.journalOf(iso) }),
      getPageBlocksTree: async () => [],
      upsertProperty: async (name, schema) => {
        const r = registry.get(name);
        if (r && r.schema?.type !== schema?.type && [...blocks.values()].some((b) => b.props[r.ident] !== undefined)) {
          throw new Error("This property's type can't be changed because it has existing data.");
        }
        registry.set(name, { ident: `:plugin.property.logseq-github-sync/${name}`, schema });
      },
      upsertBlockProperty: async (uuid, key, value) => {
        if (api.refNumbers && typeof value === 'number' && registry.get(key.replace(/^.*\//, ''))?.schema?.type === 'number') {
          const id = nextId++;
          api.values.set(id, value);
          value = { id };
        } else if (api.refTexts && typeof value === 'string') {
          const id = nextId++;
          api.texts.set(id, value);
          value = { id };
        }
        blocks.get(uuid).props[key] = value;
      },
      removeBlockProperty: async (uuid, key) => { delete blocks.get(uuid).props[key]; },
      updateBlock: async (uuid, content) => { blocks.get(uuid).title = content; },
      getPage: async (name) => pages.get(name.toLowerCase()) || null,
      createPage: async (name) => page(name),
      appendBlockInPage: async (_page, title) => { const b = api.addBlock({ title, tags: [] }); return { uuid: b.uuid, id: b.id }; },
      removeBlock: async (uuid) => { blocks.delete(uuid); },
      addBlockTag: async (uuid, tagUuid) => {
        const p = [...pages.values()].find((x) => x.uuid === tagUuid && x.isTag);
        if (!p) throw new Error(`Not a tag: ${tagUuid}`);
        const pg = [...pages.values()].find((x) => x.uuid === uuid);
        if (pg) { (pg.tags ||= new Set()).add(tagUuid); return; }
        blocks.get(uuid).tags.add(p.name.toLowerCase());
      },
      getCurrentBlock: async () => null,
    },
  };
  api.ident = ident;
  // Mode « vrai graphe » : un :find à une seule variable revient aplati.
  const rawQuery = api.DB.datascriptQuery;
  api.DB.datascriptQuery = async (q) => {
    const rows = await rawQuery(q);
    if (!api.flatSingle || !Array.isArray(rows) || !/^\[:find \?[\w-]+ :where/.test(q)) return rows;
    return rows.map((r) => (Array.isArray(r) ? r[0] : r));
  };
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
    number: i.number, id: i.id, node_id: `node-${i.number}`, title: i.title, body: i.body, state: i.state,
    state_reason: i.state === 'closed' ? i.stateReason || 'completed' : null,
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

  const project = {
    id: 'P1',
    fields: [
      { id: 'F-niv', name: 'Niveau', dataType: 'SINGLE_SELECT', options: [{ id: 'o-obj', name: 'objectif' }, { id: 'o-mois', name: 'mois' }] },
      { id: 'F-target', name: 'Target date', dataType: 'DATE' },
      { id: 'F-title', name: 'Title', dataType: 'TITLE' },
    ],
    items: new Map(), // numéro → { id, values: { champ: valeur } }
  };

  function graphqlCall(body) {
    const { query, variables: v } = body;
    calls.push({ method: 'GRAPHQL', path: query.match(/^\s*(query|mutation)[^{]*\{\s*(\w+)/)?.[2], body: v });
    const fieldById = (id) => project.fields.find((f) => f.id === id);
    const itemById = (id) => [...project.items.values()].find((i) => i.id === id);
    if (query.includes('repositoryOwner')) {
      if (api.projectDenied) return json({ errors: [{ message: 'Resource not accessible by personal access token' }] });
      return json({ data: { repositoryOwner: { projectV2: {
        id: project.id,
        fields: { nodes: project.fields.map((f) => ({ id: f.id, name: f.name, dataType: f.dataType, ...(f.options ? { options: f.options } : {}) })) },
        items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [...project.items.entries()].map(([n, it]) => ({
          id: it.id,
          content: { number: n, repository: { nameWithOwner: repo } },
          fieldValues: { nodes: Object.entries(it.values).map(([name, val]) => {
            const f = project.fields.find((x) => x.name === name);
            const k = f.dataType === 'DATE' ? 'date' : f.dataType === 'SINGLE_SELECT' ? 'name' : 'text';
            return { [k]: val, field: { name } };
          }) },
        })) },
      } } } });
    }
    if (query.includes('addProjectV2ItemById')) {
      const issue = [...issues.values()].find((i) => `node-${i.number}` === v.c);
      const id = `item-${issue.number}`;
      project.items.set(issue.number, { id, values: {} });
      return json({ data: { addProjectV2ItemById: { item: { id } } } });
    }
    if (query.includes('updateProjectV2ItemFieldValue')) {
      const f = fieldById(v.f);
      const val = v.v.singleSelectOptionId ? f.options.find((o) => o.id === v.v.singleSelectOptionId).name : v.v.date ?? v.v.text ?? String(v.v.number);
      itemById(v.i).values[f.name] = val;
      return json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: v.i } } } });
    }
    if (query.includes('clearProjectV2ItemFieldValue')) {
      delete itemById(v.i).values[fieldById(v.f).name];
      return json({ data: {} });
    }
    return json({ errors: [{ message: 'requête non simulée' }] });
  }

  const api = { projectDenied: false };

  async function fetch(url, init = {}) {
    if (url.endsWith('/graphql')) return graphqlCall(JSON.parse(init.body));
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
      const i = issues.get(Number(m[1]));
      Object.assign(i, body);
      if (body.state_reason) i.stateReason = body.state_reason;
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
    if (method === 'POST' && (m = path.match(/^\/issues\/(\d+)\/labels$/))) {
      const i = issues.get(Number(m[1]));
      i.labels = [...new Set([...i.labels, ...body.labels])];
      return json({});
    }
    if (method === 'DELETE' && (m = path.match(/^\/issues\/(\d+)\/labels\/(.+)$/))) {
      const i = issues.get(Number(m[1]));
      i.labels = i.labels.filter((l) => l !== decodeURIComponent(m[2]));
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

  return Object.assign(api, { issues, calls, add, fetch, project, writes: () => calls.filter((c) => c.method !== 'GET' && c.path !== 'repositoryOwner') });
}
