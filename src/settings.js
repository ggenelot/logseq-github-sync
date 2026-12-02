const REPO_RE = /^[^\s/]+\/[^\s/]+$/;

export const settingsSchema = [
  { key: 'githubRepo', type: 'string', default: '', title: 'Dépôt GitHub', description: 'owner/nom, par exemple ggenelot/these.' },
  { key: 'githubToken', type: 'string', default: '', title: 'Token GitHub', description: 'Token fin : Issues, Pull requests et Contents en lecture et écriture sur ce dépôt.' },
  { key: 'importPage', type: 'string', default: 'GitHub', title: "Page d'import", description: 'Page où sont créés les projets importés depuis GitHub.' },
  { key: 'importClosed', type: 'boolean', default: false, title: 'Importer aussi les issues et PR fermées', description: 'Sinon, seules les ouvertes sont importées (les nœuds déjà liés restent synchronisés).' },
  { key: 'importProperties', type: 'string', inputAs: 'textarea', default: '', title: 'Propriétés par défaut', description: 'Ajoutées aux projets synchronisés qui ne les ont pas. Une par ligne, « nom:: valeur », par exemple « scope:: thèse ». Pour une propriété à valeurs fixes, la valeur doit en faire partie.' },
  { key: 'baseBranch', type: 'string', default: 'main', title: 'Branche de base des PR', description: '' },
  { key: 'excludeQuery', type: 'string', inputAs: 'textarea', default: '', title: "Requête d'exclusion", description: 'Projets à ne jamais synchroniser : requête simple, bloc #+BEGIN_QUERY ou Datalog [:find ?uuid ...]. Les blocs renvoyés sont ignorés.' },
];

export function getSettings() {
  const s = logseq.settings || {};
  const repo = (s.githubRepo || '').trim();
  const token = (s.githubToken || '').trim();
  if (!REPO_RE.test(repo) || !token) return null;
  return {
    repo,
    token,
    importPage: (s.importPage || 'GitHub').trim(),
    importClosed: Boolean(s.importClosed),
    importProperties: parsePropertyLines(s.importProperties),
    baseBranch: (s.baseBranch || 'main').trim(),
    excludeQuery: s.excludeQuery || '',
  };
}

export function parsePropertyLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^:]+?)\s*::\s*(.+?)\s*$/);
    if (m) out.push({ name: m[1], value: m[2] });
  }
  return out;
}
