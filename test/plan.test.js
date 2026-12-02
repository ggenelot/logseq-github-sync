import { describe, expect, it } from 'vitest';
import { normalizeItems, parseClosingRefs, resolve3, slugify } from '../src/plan.js';
import { cleanTitle, retitle } from '../src/graph.js';
import { normalizeQuery } from '../src/query.js';

describe('parseClosingRefs', () => {
  it('lit les mots-clés GitHub', () => {
    expect(parseClosingRefs('Closes #12\nfixes: #3, resolved #12')).toEqual([12, 3]);
  });
  it('ignore les références sans mot-clé ou vers un autre dépôt', () => {
    expect(parseClosingRefs('voir #4, closes autre/depot#5')).toEqual([]);
  });
});

describe('resolve3', () => {
  it.each([
    ['a', 'a', 'a', 'noop'],
    ['a', 'b', 'a', 'push'],
    ['a', 'a', 'b', 'pull'],
    ['a', 'b', 'b', 'converged'],
    ['a', 'b', 'c', 'conflict'],
  ])('S=%s L=%s G=%s → %s', (S, L, G, action) => {
    expect(resolve3(S, L, G).action).toBe(action);
  });
});

describe('normalizeItems', () => {
  const repo = 'o/r';
  const issues = [
    { number: 1, id: 11, title: 'Objectif', state: 'open', labels: [{ name: 'objectif' }] },
    { number: 2, id: 12, title: 'Mois', state: 'open', parent_issue_url: 'https://api.github.com/repos/o/r/issues/1' },
    { number: 3, id: 13, title: 'PR', state: 'closed', body: 'Closes #2', pull_request: { merged_at: 'x' } },
    { number: 4, id: 14, title: 'Ailleurs', state: 'open', parent_issue_url: 'https://api.github.com/repos/x/y/issues/1' },
  ];
  const items = normalizeItems(issues, [{ number: 3, head: { ref: 'b' }, merged_at: 'x' }], repo);
  it('parent des sous-issues, et des PR via Closes', () => {
    expect(items.get(2).parent).toBe(1);
    expect(items.get(3).parent).toBe(2);
    expect(items.get(4).parent).toBe(null);
  });
  it('état merged et branche des PR', () => {
    expect(items.get(3)).toMatchObject({ kind: 'pr', state: 'merged', branch: 'b' });
    expect(items.get(1).labels).toEqual(['objectif']);
  });
});

describe('titres', () => {
  it('retire et conserve les tags', () => {
    expect(cleanTitle('Chapitre méthode #projet #[[PR]]')).toBe('Chapitre méthode');
    expect(retitle('Ancien #projet', 'Nouveau')).toBe('Nouveau #projet');
  });
  it('slugify', () => {
    expect(slugify('Chapitre méthode : v1 !')).toBe('chapitre-methode-v1');
  });
});

describe('normalizeQuery', () => {
  it('reconnaît les formes de requête', () => {
    expect(normalizeQuery('')).toBe(null);
    expect(normalizeQuery('(page-tags perso)')).toEqual({ kind: 'simple', query: '(page-tags perso)' });
    expect(normalizeQuery(':find ?u :where [?b :block/uuid ?u]').kind).toBe('datalog');
    expect(normalizeQuery('#+BEGIN_QUERY\n{:title "x" :query [:find ?u]}\n#+END_QUERY').query).toBe('[:find ?u]');
  });
});
