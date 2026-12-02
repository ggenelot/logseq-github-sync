import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeGithub, makeFakeLogseq } from './fake-logseq.js';
import { runSync } from '../src/sync.js';
import { createFromBlock } from '../src/create.js';

const REPO = 'o/these';
let ls;
let gh;

beforeEach(() => {
  ls = makeFakeLogseq({ githubRepo: REPO, githubToken: 't', importPage: 'GitHub', baseBranch: 'main' });
  gh = makeFakeGithub(REPO);
  globalThis.logseq = ls;
  vi.stubGlobal('fetch', gh.fetch);
});

function seedCalendar() {
  const objectif = gh.add({ title: 'Chapitre méthode v1', labels: ['objectif', 'prio:A'] });
  const mois = gh.add({ title: 'Décembre : plan détaillé', parent: objectif });
  const pr = gh.add({ title: 'Plan du chapitre méthode', pr: true, body: 'Closes #2', branch: 'plan-methode' });
  gh.add({ title: 'Vieille issue', state: 'closed' });
  return { objectif, mois, pr };
}

describe('import et sync GitHub → Logseq', () => {
  it('importe les ouvertes avec leur parent, puis ne réécrit plus rien', async () => {
    seedCalendar();
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, imported: 3, error: 0 });

    const obj = ls.find('Chapitre méthode v1');
    const mois = ls.find('Décembre : plan détaillé');
    const pr = ls.find('Plan du chapitre méthode');
    expect(ls.find('Vieille issue')).toBeUndefined();
    expect(ls.prop(mois.uuid, 'projet-parent')).toBe(obj.id);
    expect(ls.prop(pr.uuid, 'projet-parent')).toBe(mois.id);
    expect(pr.tags.has('pr')).toBe(true);
    expect(ls.prop(pr.uuid, 'pr-state')).toBe('open');
    expect(ls.prop(obj.uuid, 'pr-labels')).toEqual(['objectif', 'prio:A']);
    expect(gh.writes()).toEqual([]);

    const before = JSON.stringify([...ls.blocks.values()].map((b) => [b.title, b.props]));
    await runSync();
    expect(JSON.stringify([...ls.blocks.values()].map((b) => [b.title, b.props]))).toBe(before);
  });

  it('suit un changement de titre côté GitHub', async () => {
    seedCalendar();
    await runSync();
    gh.issues.get(1).title = 'Chapitre méthode v1 (révisé)';
    await runSync();
    expect(ls.find('Chapitre méthode v1 (révisé)')).toBeDefined();
    expect(gh.writes()).toEqual([]);
  });
});

describe('Logseq → GitHub', () => {
  it('pousse titre et corps modifiés dans Logseq, en gardant les tags du bloc', async () => {
    seedCalendar();
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    obj.title = 'Chapitre méthode complet #projet';
    obj.props[ls.ident('pr-body')] = 'Critères : relu par la directrice';
    await runSync();
    expect(gh.writes()).toEqual([{ method: 'PATCH', path: '/issues/1', body: { title: 'Chapitre méthode complet', body: 'Critères : relu par la directrice' } }]);
    expect(gh.issues.get(1).title).toBe('Chapitre méthode complet');
  });

  it('conflit si les deux côtés ont changé : rien n’est écrit', async () => {
    seedCalendar();
    await runSync();
    ls.find('Chapitre méthode v1').title = 'Version Logseq';
    gh.issues.get(1).title = 'Version GitHub';
    await runSync();
    const node = ls.find('Version Logseq');
    expect(ls.prop(node.uuid, 'sync-status')).toBe('error');
    expect(ls.prop(node.uuid, 'sync-error')).toMatch(/conflit sur le titre/);
    expect(gh.writes()).toEqual([]);
  });

  it('change le parent d’une sous-issue, et le retire', async () => {
    seedCalendar();
    gh.add({ title: 'Chapitre résultats v1', labels: ['objectif'] });
    await runSync();
    const mois = ls.find('Décembre : plan détaillé');
    const autre = ls.find('Chapitre résultats v1');
    mois.props[ls.ident('projet-parent')] = autre.id;
    await runSync();
    expect(gh.issues.get(2).parent).toBe(5);

    delete mois.props[ls.ident('projet-parent')];
    await runSync();
    expect(gh.issues.get(2).parent).toBe(null);
    expect(ls.prop(mois.uuid, 'sync-status')).toBe('ok');
  });

  it('refuse de changer le parent d’une PR autrement que par le corps', async () => {
    seedCalendar();
    await runSync();
    const pr = ls.find('Plan du chapitre méthode');
    pr.props[ls.ident('projet-parent')] = ls.find('Chapitre méthode v1').id;
    await runSync();
    expect(ls.prop(pr.uuid, 'sync-error')).toMatch(/Closes #n/);
    expect(gh.writes()).toEqual([]);
  });
});

describe('projets perso et anciens nœuds', () => {
  it('ne touche ni aux projets sans numéro, ni aux projets exclus', async () => {
    seedCalendar();
    const perso = ls.addBlock({ title: 'Repeindre la cuisine #projet' });
    const exclu = ls.addBlock({ title: 'Exclu #projet', props: { ':user.property/pr-number': 1 } });
    ls.settings.excludeQuery = '[:find ?u :where [?b :block/uuid ?u]]';
    ls.queryResult = () => [[exclu.uuid]];
    await runSync();
    expect(perso.props).toEqual({});
    expect(exclu.props).toEqual({ ':user.property/pr-number': 1 });
    expect(ls.find('Chapitre méthode v1')).toBeUndefined(); // #1 déjà lié (au nœud exclu) : pas réimporté
  });

  it('une requête d’exclusion invalide arrête tout', async () => {
    seedCalendar();
    ls.settings.excludeQuery = '[:find ?u';
    ls.DB.datascriptQuery = async () => { throw new Error('parse'); };
    await runSync();
    expect(ls.blocks.size).toBe(0);
    expect(ls.messages.at(-1).level).toBe('error');
  });

  it('ancien nœud #PR (propriétés d’un autre plugin) : réutilise ses propriétés, conflit si titres différents', async () => {
    seedCalendar();
    const old = ls.addBlock({
      title: 'Rédiger le plan #PR',
      tags: ['PR'],
      props: { ':plugin.property.logseq-myst/pr-number': 3, ':plugin.property.logseq-myst/pr-body': 'Closes #2', ':plugin.property.logseq-myst/pr-body-synced': 'Closes #2' },
    });
    ls.registry.set('pr-number', { ident: ':plugin.property.logseq-myst/pr-number' });
    ls.registry.set('pr-state', { ident: ':plugin.property.logseq-myst/pr-state' });
    await runSync();
    expect(ls.find('Plan du chapitre méthode')).toBeUndefined();
    expect(old.props[':plugin.property.logseq-myst/pr-state']).toBe('open');
    expect(ls.prop(old.uuid, 'sync-error')).toMatch(/conflit sur le titre/);
    expect(gh.writes()).toEqual([]);
  });
});

describe('création depuis Logseq', () => {
  it('crée une issue sous un objectif, puis la rattache', async () => {
    seedCalendar();
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    const node = ls.addBlock({ title: 'Janvier : rédaction #projet', props: { [ls.ident('projet-parent')]: obj.id } });
    await createFromBlock(node.uuid, 'issue');
    const n = ls.prop(node.uuid, 'pr-number');
    expect(gh.issues.get(n)).toMatchObject({ title: 'Janvier : rédaction', parent: 1, pr: false });
    expect(ls.prop(node.uuid, 'sync-status')).toBe('ok');
  });

  it('crée une PR avec sa branche et « Closes #n »', async () => {
    seedCalendar();
    await runSync();
    const mois = ls.find('Décembre : plan détaillé');
    const node = ls.addBlock({ title: 'Rédiger la section 2 #projet', props: { [ls.ident('projet-parent')]: mois.id } });
    await createFromBlock(node.uuid, 'pr');
    const n = ls.prop(node.uuid, 'pr-number');
    expect(gh.issues.get(n)).toMatchObject({ pr: true, branch: 'rediger-la-section-2', body: 'Closes #2' });
    expect(node.tags.has('pr')).toBe(true);
    expect(ls.prop(node.uuid, 'sync-status')).toBe('ok');
    expect(ls.prop(node.uuid, 'projet-parent')).toBe(mois.id);
  });

  it('refuse un projet déjà lié', async () => {
    seedCalendar();
    await runSync();
    await createFromBlock(ls.find('Chapitre méthode v1').uuid, 'issue');
    expect(ls.messages.at(-1)).toMatchObject({ level: 'error' });
    expect(gh.writes()).toEqual([]);
  });
});

describe("propriétés ajoutées à l'import", () => {
  it('écrit la valeur fixe « thèse » sur les projets importés', async () => {
    seedCalendar();
    ls.settings.importProperties = 'scope:: thèse';
    ls.queryResult = (q) => {
      if (q.includes(':block/closed-value-property')) return [[901, 'perso'], [902, 'thèse']];
      if (q.includes('"scope"')) return [[':user.property/scope-Chu9tXgO', ':db.cardinality/many']];
      return [];
    };
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    expect(obj.props[':user.property/scope-Chu9tXgO']).toEqual([902]);
  });

  it('signale une valeur inconnue sans bloquer la sync', async () => {
    seedCalendar();
    ls.settings.importProperties = 'scope:: these';
    ls.queryResult = (q) => (q.includes(':block/closed-value-property') ? [[902, 'thèse']] : [[':user.property/scope-x', ':db.cardinality/one']]);
    const stats = await runSync();
    expect(stats.error).toBe(0);
    expect(ls.messages.at(-1)).toMatchObject({ level: 'warning' });
    expect(ls.messages.at(-1).msg).toMatch(/scope:: these non appliqué/);
  });
});

describe('tags', () => {
  it("sans classe #projet : pas d'import, pas de bloc orphelin, le reste continue", async () => {
    seedCalendar();
    ls.Editor.getPage = async () => null;
    for (const p of ['projet', 'PR']) (await ls.Editor.createPage(p)).isTag = false;
    const stats = await runSync();
    expect(stats.imported).toBe(0);
    expect(ls.blocks.size).toBe(0);
    expect(ls.messages.at(-1).msg).toMatch(/import impossible/);
  });
});
