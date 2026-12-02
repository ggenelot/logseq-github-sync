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
  const SCOPE = ':user.property/scope-Chu9tXgO';
  beforeEach(() => {
    ls.userProps[SCOPE] = { title: 'scope', many: true };
    ls.closed[SCOPE] = [{ id: 901, uuid: 'v-perso', title: 'perso' }, { id: 902, uuid: 'v-these', title: 'thèse' }];
  });

  it('écrit la valeur fixe « thèse » sur les projets importés', async () => {
    seedCalendar();
    ls.settings.importProperties = 'scope:: thèse';
    await runSync();
    expect(ls.find('Chapitre méthode v1').props[SCOPE]).toEqual([902]);
  });

  it("essaie une autre forme si l'API ignore la première", async () => {
    seedCalendar();
    ls.settings.importProperties = 'scope:: thèse';
    const up = ls.Editor.upsertBlockProperty;
    ls.Editor.upsertBlockProperty = async (uuid, key, value) => {
      if (key === SCOPE) {
        const v = Array.isArray(value) ? value[0] : value;
        if (v === 'v-these') return up(uuid, key, [902]); // seule la forme uuid « prend »
        return undefined;
      }
      return up(uuid, key, value);
    };
    await runSync();
    expect(ls.find('Chapitre méthode v1').props[SCOPE]).toEqual([902]);
  });

  it('signale une valeur inconnue sans bloquer la sync', async () => {
    seedCalendar();
    ls.settings.importProperties = 'scope:: these';
    const stats = await runSync();
    expect(stats.error).toBe(0);
    expect(ls.messages.at(-1)).toMatchObject({ level: 'warning' });
    expect(ls.messages.at(-1).msg).toMatch(/scope:: these non appliqué/);
  });
});

describe('statut', () => {
  const setStatus = (uuid, x) => { ls.blocks.get(uuid).props[':logseq.property/status'] = 700 + ['backlog', 'todo', 'doing', 'done', 'canceled'].indexOf(x); };

  it('GitHub → Logseq : issue fermée = Done, PR mergée = Done, abandon = Canceled', async () => {
    seedCalendar();
    gh.add({ title: 'Abandonnée', state: 'closed' });
    ls.settings.importClosed = true;
    gh.issues.get(5).stateReason = 'not_planned';
    gh.issues.get(3).state = 'closed';
    gh.issues.get(3).merged = true;
    await runSync();
    expect(ls.status(ls.find('Plan du chapitre méthode').uuid)).toBe('done');
    expect(ls.status(ls.find('Vieille issue').uuid)).toBe('done');
    expect(ls.status(ls.find('Abandonnée').uuid)).toBe('canceled');
    expect(ls.status(ls.find('Chapitre méthode v1').uuid)).toBeUndefined();
    expect(gh.writes()).toEqual([]);
  });

  it('Logseq → GitHub : Done ferme l’issue, Todo la rouvre', async () => {
    seedCalendar();
    await runSync();
    const mois = ls.find('Décembre : plan détaillé');
    setStatus(mois.uuid, 'done');
    await runSync();
    expect(gh.issues.get(2)).toMatchObject({ state: 'closed', state_reason: 'completed' });
    setStatus(mois.uuid, 'doing');
    await runSync();
    expect(gh.issues.get(2).state).toBe('open');
    expect(ls.prop(mois.uuid, 'sync-status')).toBe('ok');
  });

  it('une PR ne se ferme pas depuis Logseq', async () => {
    seedCalendar();
    await runSync();
    const pr = ls.find('Plan du chapitre méthode');
    setStatus(pr.uuid, 'done');
    await runSync();
    expect(ls.prop(pr.uuid, 'sync-error')).toMatch(/statut d'une PR/);
    expect(gh.writes()).toEqual([]);
  });

  it('premier passage : Logseq Done et GitHub ouvert = conflit, rien envoyé', async () => {
    seedCalendar();
    const old = ls.addBlock({ title: 'Chapitre méthode v1 #projet', props: { ':user.property/pr-number': 1 } });
    ls.registry.set('pr-number', { ident: ':user.property/pr-number' });
    setStatus(old.uuid, 'done');
    await runSync();
    expect(ls.prop(old.uuid, 'sync-error')).toMatch(/conflit sur le statut/);
    expect(gh.writes()).toEqual([]);
  });
});

describe('pr-number illisible par getBlockProperties', () => {
  it('lu dans la base : pas de réimport', async () => {
    seedCalendar();
    await runSync();
    const before = ls.blocks.size;
    const get = ls.Editor.getBlockProperties;
    ls.Editor.getBlockProperties = async (uuid) => {
      const props = await get(uuid);
      for (const k of Object.keys(props)) if (k.endsWith('/pr-number')) props[k] = { id: 99999 };
      return props;
    };
    const stats = await runSync();
    expect(ls.blocks.size).toBe(before);
    expect(stats).toMatchObject({ imported: 0, error: 0 });
  });

  it('nœuds que getTagObjects ne renvoie pas encore : synchronisés quand même', async () => {
    seedCalendar();
    ls.Editor.getTagObjects = async () => [];
    const stats = await runSync();
    expect(stats).toMatchObject({ imported: 3, ok: 3 });
    expect(ls.prop(ls.find('Chapitre méthode v1').uuid, 'pr-state')).toBe('open');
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

describe('champs du GitHub Project', () => {
  beforeEach(() => {
    ls.settings.projectNumber = 4;
    ls.settings.projectFields = 'niveau:: Niveau\néchéance:: Target date';
  });

  it('Project → Logseq, puis Logseq → Project (option, date, ajout au Project)', async () => {
    seedCalendar();
    gh.project.items.set(1, { id: 'item-1', values: { Niveau: 'objectif', 'Target date': '2027-06-30' } });
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    expect(ls.prop(obj.uuid, 'niveau')).toBe('objectif');
    expect(ls.prop(obj.uuid, 'échéance')).toBe('2027-06-30');
    expect(gh.writes()).toEqual([]);

    const mois = ls.find('Décembre : plan détaillé');
    mois.props[ls.ident('niveau')] = 'Mois';
    ls.setDate(obj.uuid, 'échéance', '2027-07-15');
    await runSync();
    expect(gh.project.items.get(2).values).toEqual({ Niveau: 'mois' });
    expect(gh.project.items.get(1).values['Target date']).toBe('2027-07-15');
    expect(ls.prop(mois.uuid, 'sync-status')).toBe('ok');

    const writes = gh.writes().length;
    await runSync();
    expect(gh.writes().length).toBe(writes);
  });

  it('ancienne propriété texte convertie en date, valeurs reprises, rien envoyé', async () => {
    seedCalendar();
    await runSync();
    ls.registry.get('échéance').schema = { type: 'default' }; // état avant cette version
    const obj = ls.find('Chapitre méthode v1');
    gh.project.items.set(1, { id: 'item-1', values: { 'Target date': '2027-06-30' } });
    obj.props[ls.ident('échéance')] = '2027-06-30';
    obj.props[ls.ident('échéance-synced')] = '2027-06-30';
    const mois = ls.find('Décembre : plan détaillé');
    mois.props[ls.ident('échéance')] = 'fin juin';
    mois.props[ls.ident('échéance-synced')] = 'fin juin';
    gh.project.items.set(2, { id: 'item-2', values: { 'Target date': '2027-06-15' } });
    const before = gh.writes().length;
    await runSync();
    expect(ls.registry.get('échéance').schema.type).toBe('date');
    expect(ls.prop(obj.uuid, 'échéance')).toBe('2027-06-30');
    expect(ls.prop(mois.uuid, 'échéance')).toBe('2027-06-15'); // illisible : repris du Project
    expect(gh.writes().length).toBe(before);
    expect(ls.messages.at(-1).msg).toMatch(/converti en date/);
  });

  it('Status du Project ↔ statut Logseq', async () => {
    gh.project.fields.push({ id: 'F-status', name: 'Status', dataType: 'SINGLE_SELECT', options: [{ id: 's-todo', name: 'Todo' }, { id: 's-prog', name: 'In progress' }, { id: 's-done', name: 'Done' }] });
    seedCalendar();
    gh.project.items.set(1, { id: 'item-1', values: { Status: 'In progress' } });
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    expect(ls.status(obj.uuid)).toBe('doing');

    obj.props[':logseq.property/status'] = 703; // Done
    await runSync();
    expect(gh.project.items.get(1).values.Status).toBe('Done');
    expect(gh.issues.get(1).state).toBe('closed');

    const writes = gh.writes().length;
    await runSync();
    expect(gh.writes().length).toBe(writes);
  });

  it('statut Logseq sans équivalent (Backlog) : le Project garde la main', async () => {
    gh.project.fields.push({ id: 'F-status', name: 'Status', dataType: 'SINGLE_SELECT', options: [{ id: 's-todo', name: 'Todo' }, { id: 's-prog', name: 'In progress' }, { id: 's-done', name: 'Done' }] });
    seedCalendar();
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    obj.props[':logseq.property/status'] = 700; // Backlog
    gh.project.items.set(1, { id: 'item-1', values: { Status: 'Todo' } });
    await runSync();
    expect(ls.status(obj.uuid)).toBe('backlog');
    expect(gh.project.items.get(1).values.Status).toBe('Todo');
    gh.project.items.get(1).values.Status = 'In progress';
    await runSync();
    expect(ls.status(obj.uuid)).toBe('doing');
  });

  it('doublon texte d’une version précédente : supprimé, pas de vide envoyé', async () => {
    gh.project.fields.push({ id: 'F-dom', name: 'Domaine', dataType: 'SINGLE_SELECT', options: [{ id: 'd-mod', name: 'Modélisation' }] });
    ls.settings.projectFields = 'rôle:: Domaine';
    seedCalendar();
    gh.project.items.set(1, { id: 'item-1', values: { Domaine: 'Modélisation' } });
    await runSync(); // pas encore de propriété utilisateur : le plugin crée « rôle » (texte)
    const obj = ls.find('Chapitre méthode v1');
    expect(ls.prop(obj.uuid, 'rôle-synced')).toBe('Modélisation');
    const roleClass = ls.page('rôle');
    roleClass.isTag = true;
    ls.userProps[':user.property/rle-X'] = { title: 'rôle', type: 'node', many: false, classes: [roleClass.uuid] };
    await runSync();
    expect(ls.registry.has('rôle')).toBe(false);
    expect(gh.project.items.get(1).values.Domaine).toBe('Modélisation');
    expect(obj.props[':user.property/rle-X']).toBe((await ls.Editor.getPage('Modélisation')).id);
  });

  it('propriété nœud de l’utilisateur (rôle) ↔ choix unique du Project', async () => {
    const ROLE = ':user.property/rle-X';
    const roleClass = ls.page('rôle');
    roleClass.isTag = true;
    ls.userProps[ROLE] = { title: 'rôle', type: 'node', many: false, classes: [roleClass.uuid] };
    gh.project.fields.push({ id: 'F-dom', name: 'Domaine', dataType: 'SINGLE_SELECT', options: [{ id: 'd-mod', name: 'Modélisation' }, { id: 'd-ter', name: 'Terrain' }] });
    ls.settings.projectFields = 'rôle:: Domaine';
    seedCalendar();
    gh.project.items.set(1, { id: 'item-1', values: { Domaine: 'Modélisation' } });
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    const mod = await ls.Editor.getPage('Modélisation');
    expect(obj.props[ROLE]).toBe(mod.id);
    expect(mod.tags.has(roleClass.uuid)).toBe(true);
    expect(ls.registry.has('rôle')).toBe(false); // pas de doublon créé par le plugin

    const terrain = ls.page('Terrain');
    obj.props[ROLE] = terrain.id;
    await runSync();
    expect(gh.project.items.get(1).values.Domaine).toBe('Terrain');
    const writes = gh.writes().length;
    await runSync();
    expect(gh.writes().length).toBe(writes);
  });

  it('option inconnue : erreur sur le nœud, rien envoyé', async () => {
    const { loadReport } = await import('../src/report.js');
    seedCalendar();
    await runSync();
    const obj = ls.find('Chapitre méthode v1');
    obj.props[ls.ident('niveau')] = 'semaine';
    await runSync();
    expect(ls.prop(obj.uuid, 'sync-error')).toMatch(/« semaine » n'est pas une option/);
    expect(loadReport().erreurs).toEqual([{ numero: 1, titre: 'Chapitre méthode v1', erreur: expect.stringMatching(/semaine/) }]);
  });

  it('Project inaccessible : avertissement, le reste est synchronisé', async () => {
    seedCalendar();
    gh.projectDenied = true;
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, error: 0 });
    expect(ls.messages.at(-1).msg).toMatch(/champs du Project ignorés/);
  });
});

describe('graphe réel : textes stockés comme entités', () => {
  it('titre et corps relus : pas de faux conflit, pas de réécriture', async () => {
    ls.refNumbers = true;
    ls.refTexts = true;
    seedCalendar();
    await runSync();
    const writes = gh.writes().length;
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, error: 0 });
    expect(gh.writes().length).toBe(writes);
    const obj = ls.find('Chapitre méthode v1');
    obj.title = 'Chapitre méthode, version 2 #projet';
    await runSync();
    expect(gh.issues.get(1).title).toBe('Chapitre méthode, version 2');
  });
});


describe('graphe réel : pr-number stocké comme entité', () => {
  it('deux passages : aucun doublon', async () => {
    ls.refNumbers = true;
    seedCalendar();
    await runSync();
    const n = ls.blocks.size;
    const stats = await runSync();
    expect(ls.blocks.size).toBe(n);
    expect(stats).toMatchObject({ imported: 0, ok: 3, error: 0 });
  });

  it('attribut de contenu inconnu : import suspendu, pas de doublon', async () => {
    ls.refNumbers = true;
    seedCalendar();
    await runSync();
    const n = ls.blocks.size;
    ls.valueAttr = ':autre/attribut';
    await runSync();
    expect(ls.blocks.size).toBe(n);
    expect(ls.messages.at(-1).msg).toMatch(/import suspendu/);
  });
});

describe('doublons', () => {
  it('supprime les doublons de la page d’import, garde le nœud de l’utilisateur', async () => {
    const { removeDuplicates } = await import('../src/dedupe.js');
    seedCalendar();
    await runSync();
    const importPage = await ls.Editor.getPage('GitHub');
    const mine = ls.addBlock({ title: 'Mon objectif #projet', props: { [ls.ident('pr-number')]: 1 } });
    const dup = ls.addBlock({ title: 'Chapitre méthode v1 #projet', props: { [ls.ident('pr-number')]: 2 } });
    for (const b of [dup, ls.find('Chapitre méthode v1')]) b.page = importPage.id;
    ls.find('Décembre : plan détaillé').page = importPage.id;
    const res = await removeDuplicates();
    expect(res).toEqual({ removed: 2, kept: 0 });
    expect(ls.blocks.has(mine.uuid)).toBe(true);
    expect(ls.blocks.has(dup.uuid)).toBe(false);
    expect(ls.find('Décembre : plan détaillé')).toBeDefined();
  });
});

describe('graphe réel : getTagObjects vide', () => {
  it('trouve les projets par la classe et ajoute scope aux projets existants', async () => {
    const SCOPE = ':user.property/scope-Chu9tXgO';
    ls.userProps[SCOPE] = { title: 'scope', many: true };
    ls.closed[SCOPE] = [{ id: 901, uuid: 'v-perso', title: 'perso' }, { id: 902, uuid: 'v-these', title: 'thèse' }];
    ls.refNumbers = true;
    seedCalendar();
    await runSync();
    ls.Editor.getTagObjects = async () => [];
    ls.settings.importProperties = 'scope:: thèse';
    const perso = ls.find('Chapitre méthode v1');
    perso.props[SCOPE] = [901];
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, imported: 0, error: 0 });
    expect(ls.find('Décembre : plan détaillé').props[SCOPE]).toEqual([902]);
    expect(perso.props[SCOPE]).toEqual([901]); // déjà présente : pas touchée
  });

  it('sans classe ni getTagObjects : les blocs à pr-number restent synchronisés', async () => {
    ls.refNumbers = true;
    seedCalendar();
    await runSync();
    ls.Editor.getTagObjects = async () => [];
    ls.noClassQuery = true;
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, imported: 0 });
  });

  it('requêtes à une variable renvoyées aplaties, getTagObjects en échec', async () => {
    const SCOPE = ':user.property/scope-Chu9tXgO';
    ls.userProps[SCOPE] = { title: 'scope', many: true };
    ls.closed[SCOPE] = [{ id: 901, uuid: 'v-perso', title: 'perso' }, { id: 902, uuid: 'v-these', title: 'thèse' }];
    ls.refNumbers = true;
    seedCalendar();
    await runSync();
    ls.flatSingle = true;
    ls.Editor.getTagObjects = async () => { throw new Error('échec'); };
    ls.settings.importProperties = 'scope:: thèse';
    const stats = await runSync();
    expect(stats).toMatchObject({ ok: 3, imported: 0, error: 0 });
    expect(ls.find('Chapitre méthode v1').props[SCOPE]).toEqual([902]);
  });
});

describe('diagnostic', () => {
  it('rapporte classes, nœuds, Project, sans écrire le token', async () => {
    const { runDiagnostic } = await import('../src/diagnose.js');
    seedCalendar();
    await runSync();
    ls.settings.githubToken = 'ghp_SECRET123';
    const report = await runDiagnostic();
    expect(report.logseq.version).toBe('2.0.0-fake');
    expect(report.tag_projet.getTagObjects_par_titre.erreur).toMatch(/Not a tag/);
    expect(report.tag_projet.getTagObjects_par_uuid.total).toBeGreaterThan(0);
    expect(report.noeuds.avec_numero).toBe(3);
    expect(report.pr_number_en_base.blocs).toBe(3);
    expect(report.derniere_synchro.message).toMatch(/3 synchronisés/);
    expect(JSON.stringify(report)).not.toContain('ghp_SECRET123');
  });
});

