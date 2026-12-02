// Commande « GitHub : supprimer les doublons importés ».
// Pour chaque pr-number porté par plusieurs nœuds, garde un nœud hors de la page d'import
// s'il y en a un, sinon le plus ancien, et supprime les autres nœuds de la page d'import.
// Ne supprime jamais un bloc hors de la page d'import, ni un bloc qui a des enfants.

import { getProjectNodes, queryNumbers } from './graph.js';
import { getSettings } from './settings.js';

export async function removeDuplicates() {
  const s = getSettings();
  if (!s) return logseq.UI.showMsg('Renseigne le dépôt et le token dans les réglages du plugin.', 'error');
  const importPage = await logseq.Editor.getPage(s.importPage).catch(() => null);
  if (!importPage) return logseq.UI.showMsg(`Page « ${s.importPage} » introuvable.`, 'warning');

  const { numbers } = await queryNumbers();
  const nodes = await getProjectNodes();
  const known = new Set(nodes.map((n) => n.uuid));
  for (const uuid of numbers.keys()) {
    if (known.has(uuid)) continue;
    const b = await logseq.Editor.getBlock(uuid).catch(() => null);
    if (b) nodes.push({ uuid, id: b.id, number: null });
  }
  for (const n of nodes) if (numbers.has(n.uuid)) n.number = numbers.get(n.uuid);

  const groups = new Map();
  for (const n of nodes) if (n.number !== null) groups.set(n.number, [...(groups.get(n.number) || []), n]);

  let removed = 0;
  let kept = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const info = [];
    for (const n of group) {
      const b = await logseq.Editor.getBlock(n.uuid, { includeChildren: true }).catch(() => null);
      if (!b) continue;
      const pageId = b.page?.id ?? b.page;
      info.push({ ...n, onImportPage: pageId === importPage.id, hasChildren: (b.children || []).length > 0 });
    }
    info.sort((a, b) => Number(a.onImportPage) - Number(b.onImportPage) || a.id - b.id);
    const [, ...rest] = info;
    for (const n of rest) {
      if (!n.onImportPage || n.hasChildren) { kept++; continue; }
      await logseq.Editor.removeBlock(n.uuid);
      removed++;
    }
  }
  const extra = kept ? ` · ${kept} doublon(s) gardé(s) (hors page d'import ou avec enfants)` : '';
  await logseq.UI.showMsg(`${removed} doublon(s) supprimé(s)${extra}`, kept ? 'warning' : 'success');
  return { removed, kept };
}
