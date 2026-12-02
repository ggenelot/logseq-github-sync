import '@logseq/libs';
import { createFromBlock } from './create.js';
import { removeDuplicates } from './dedupe.js';
import { runDiagnostic } from './diagnose.js';
import { settingsSchema } from './settings.js';
import { runSync } from './sync.js';
import { saveReport } from './report.js';

function main() {
  logseq.useSettingsSchema(settingsSchema);

  logseq.App.registerCommandPalette({ key: 'github-sync-run', label: 'GitHub : synchroniser' }, () =>
    runSync().catch((err) => {
      console.error('[github-sync]', err);
      saveReport({ niveau: 'error', message: `Synchronisation échouée : ${err?.message || err}`, pile: String(err?.stack || '').split('\n').slice(0, 6) });
      logseq.UI.showMsg(`Synchronisation échouée : ${err?.message || err}`, 'error');
    }));

  logseq.App.registerCommandPalette({ key: 'github-sync-dedupe', label: 'GitHub : supprimer les doublons importés' }, () =>
    removeDuplicates().catch((err) => logseq.UI.showMsg(`Échec : ${err?.message || err}`, 'error')));

  logseq.App.registerCommandPalette({ key: 'github-sync-diagnostic', label: 'GitHub : diagnostic' }, () =>
    runDiagnostic().catch((err) => logseq.UI.showMsg(`Diagnostic échoué : ${err?.message || err}`, 'error')));

  const creators = [
    ['issue', 'GitHub : créer une issue pour ce projet'],
    ['pr', 'GitHub : créer une PR pour ce projet'],
  ];
  for (const [kind, label] of creators) {
    logseq.Editor.registerSlashCommand(label, async () => {
      const block = await logseq.Editor.getCurrentBlock();
      await createFromBlock(block?.uuid, kind);
    });
    logseq.Editor.registerBlockContextMenuItem(label, ({ uuid }) => createFromBlock(uuid, kind));
  }
}

logseq.ready(main).catch(console.error);
