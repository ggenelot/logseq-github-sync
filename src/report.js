// Compte rendu de la dernière synchronisation, relu par le diagnostic.
// Gardé en mémoire et dans le localStorage du plugin (survit au rechargement).
const KEY = 'github-sync:last-report';
let last = null;

export function saveReport(report) {
  last = { at: new Date().toISOString(), ...report };
  try { localStorage.setItem(KEY, JSON.stringify(last)); } catch { /* stockage indisponible */ }
  console.log('[github-sync] compte rendu', last);
}

export function loadReport() {
  if (last) return last;
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}
