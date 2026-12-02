const REPO_RE = /^[^\s/]+\/[^\s/]+$/;

export const settingsSchema = [
  { key: 'githubRepo', type: 'string', default: '', title: 'Dépôt GitHub', description: 'owner/nom, par exemple ggenelot/these.' },
  { key: 'githubToken', type: 'string', default: '', title: 'Token GitHub', description: 'Token fin : Issues, Pull requests et Contents en lecture et écriture sur ce dépôt.' },
  { key: 'importPage', type: 'string', default: 'GitHub', title: "Page d'import", description: 'Page où sont créés les projets importés depuis GitHub.' },
  { key: 'importClosed', type: 'boolean', default: false, title: 'Importer aussi les issues et PR fermées', description: 'Sinon, seules les ouvertes sont importées (les nœuds déjà liés restent synchronisés).' },
  { key: 'importProperties', type: 'string', inputAs: 'textarea', default: '', title: 'Propriétés par défaut', description: 'Ajoutées aux projets synchronisés qui ne les ont pas. Une par ligne, « nom:: valeur », par exemple « scope:: thèse ». Pour une propriété à valeurs fixes, la valeur doit en faire partie.' },
  { key: 'projectNumber', type: 'number', default: 0, title: 'Numéro du GitHub Project', description: 'Le n de github.com/users/<toi>/projects/n. 0 = pas de synchronisation des champs. Token : accès aux Projects (token classique avec le scope project).' },
  { key: 'projectFields', type: 'string', inputAs: 'textarea', default: 'niveau:: Niveau\npriorité:: Priorité\ndébut:: Start date\néchéance:: Target date', title: 'Champs du Project', description: 'Une ligne par champ : « propriété Logseq:: champ du Project ». Choix unique : la valeur doit être une option du champ. Champ date : la propriété Logseq devient de type date.' },
  { key: 'projectStatusField', type: 'string', default: 'Status', title: 'Champ Status du Project', description: 'Relié au statut Logseq : Todo ↔ Todo, In progress ↔ Doing, Done ↔ Done (issues seulement). Vide = pas de synchronisation.' },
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
    projectNumber: Number(s.projectNumber) || 0,
    projectFields: parsePropertyLines(s.projectFields ?? 'niveau:: Niveau\npriorité:: Priorité\ndébut:: Start date\néchéance:: Target date'),
    projectStatusField: (s.projectStatusField ?? 'Status').trim(),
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
