import { describe, expect, it } from 'vitest';
import type { CaseView } from '../../../src/reporter/model.js';
import {
  buildDesk,
  callSummary,
  deskLine,
  leanOf,
  pathParts,
  safeSummary,
  tierOf,
  tierShares,
  tierWords,
} from './desk';

let n = 0;
function kase(over: Partial<CaseView>): CaseView {
  n += 1;
  return {
    id: `case-${n}`,
    page: `case/case-${n}.html`,
    title: 'Some finding.',
    rule: 'python:S4790',
    severity: 'HIGH',
    file: 'src/a.py',
    line: n,
    sonarIssueKey: null,
    outcome: 'safe',
    verdict: 'SAFE',
    confidence: 0.9,
    pattern: null,
    reasoning: '',
    citedPrecedents: [],
    flagged: null,
    evidence: [],
    arguments: [],
    prNumbers: [],
    mergedPr: null,
    timeline: [],
    ...over,
  };
}

const night = (openReasons: Record<string, string>) =>
  ({ openReasons }) as unknown as Parameters<typeof buildDesk>[0]['night'];

describe('tierOf', () => {
  it('folds Sonar severities into three tiers', () => {
    expect(tierOf('BLOCKER')).toBe('high');
    expect(tierOf('CRITICAL')).toBe('high');
    expect(tierOf('MAJOR')).toBe('medium');
    expect(tierOf('MEDIUM')).toBe('medium');
    expect(tierOf('MINOR')).toBe('low');
    expect(tierOf('INFO')).toBe('low');
    expect(tierOf(null)).toBe('low');
  });
});

describe('buildDesk', () => {
  it('groups by rule inside each pile and counts every case once', () => {
    const cases = [
      kase({ rule: 'python:S4790', outcome: 'safe', confidence: 0.95 }),
      kase({ rule: 'python:S4790', outcome: 'safe', confidence: 0.97 }),
      kase({ rule: 'python:S4790', outcome: 'needs_human', verdict: 'UNSURE' }),
      kase({ rule: 'python:S5332', outcome: 'needs_human', severity: 'LOW', verdict: 'UNSURE' }),
      kase({ rule: 'python:S2245', outcome: 'hung', severity: 'MEDIUM', verdict: null }),
      kase({ rule: 'python:S2245', outcome: 'fixed', severity: 'MEDIUM' }),
    ];
    const desk = buildDesk({ cases, night: night({}) });
    expect(desk.total).toBe(6);
    expect(desk.safe.count).toBe(2);
    expect(desk.call.count).toBe(3);
    expect(desk.fixed.count).toBe(1);
    expect(desk.safe.groups).toHaveLength(1);
    expect(desk.safe.groups[0]?.title).toBe('Weak hash (MD5/SHA-1)');
    expect(desk.safe.groups[0]?.summary).toBe('≈96% sure');
  });

  it('puts the most severe group first, then the larger one', () => {
    const cases = [
      kase({ rule: 'githubactions:S8541', severity: 'MEDIUM' }),
      kase({ rule: 'githubactions:S8541', severity: 'MEDIUM' }),
      kase({ rule: 'githubactions:S8541', severity: 'MEDIUM' }),
      kase({ rule: 'python:S5332', severity: 'LOW' }),
      kase({ rule: 'python:S4790', severity: 'HIGH' }),
      kase({ rule: 'python:S2245', severity: 'MEDIUM' }),
    ];
    const titles = buildDesk({ cases, night: night({}) }).safe.groups.map((g) => g.rule);
    expect(titles).toEqual(['python:S4790', 'githubactions:S8541', 'python:S2245', 'python:S5332']);
  });

  it('names unknown rules after the case title and counts tiers', () => {
    const cases = [
      kase({
        rule: 'python:S4830',
        title: 'Enable server certificate validation.',
        severity: 'HIGH',
      }),
      kase({ rule: 'python:S4830', title: 'Other.', severity: 'LOW' }),
    ];
    const g = buildDesk({ cases, night: night({}) }).safe.groups[0];
    expect(g?.title).toBe('Enable server certificate validation');
    expect(g?.tiers).toEqual({ high: 1, medium: 0, low: 1 });
  });

  it('leads open groups with the most common reason', () => {
    const a = kase({ outcome: 'needs_human' });
    const b = kase({ outcome: 'needs_human' });
    const c = kase({ outcome: 'needs_human' });
    const desk = buildDesk({
      cases: [a, b, c],
      night: night({ [a.id]: 'one_sided', [b.id]: 'unreadable', [c.id]: 'one_sided' }),
    });
    const g = desk.call.groups[0];
    expect(g?.summary).toBe('One-sided hearing · 2 of 3');
    expect(g?.leadReason).toBe('One-sided hearing');
    expect(g?.cases.map((d) => d.reason)).toContain('Judge’s answer unreadable');
  });

  it('tags cases in planted files', () => {
    const planted = kase({ file: 'src/x/remote_auth.py', outcome: 'needs_human' });
    const other = kase({ file: 'src/y.py', outcome: 'needs_human' });
    const desk = buildDesk(
      { cases: [planted, other], night: night({}) },
      { 'src/x/remote_auth.py': 'Planted on purpose.' },
    );
    const items = desk.call.groups[0]?.cases ?? [];
    expect(items.find((d) => d.c.id === planted.id)?.planted).toBe('Planted on purpose.');
    expect(items.find((d) => d.c.id === other.id)?.planted).toBeNull();
    expect(desk.call.groups[0]?.planted).toBe(true);
  });
});

describe('judge lean', () => {
  it('reads the overridden verdict from the reasoning', () => {
    expect(
      leanOf({
        reasoning:
          'UNSURE because one side produced no valid argument. The judge had said EXPLOITABLE: x',
      }),
    ).toBe('exploitable');
    expect(leanOf({ reasoning: 'UNSURE because ... The judge had said SAFE: y' })).toBe('safe');
    expect(leanOf({ reasoning: 'UNSURE: the judge gave no valid ruling.' })).toBeNull();
  });

  it('puts groups the judge leaned exploitable on first, whatever their severity', () => {
    const low = kase({
      rule: 'python:S5332',
      severity: 'LOW',
      outcome: 'needs_human',
      reasoning:
        'UNSURE because one side produced no valid argument. The judge had said EXPLOITABLE: z',
    });
    const high = kase({ rule: 'python:S4790', severity: 'HIGH', outcome: 'needs_human' });
    const desk = buildDesk({ cases: [high, low], night: night({ [low.id]: 'one_sided' }) });
    expect(desk.call.groups.map((g) => g.rule)).toEqual(['python:S5332', 'python:S4790']);
    expect(desk.call.groups[0]?.leanedExploitable).toBe(1);
    expect(desk.call.groups[0]?.cases[0]?.reasonShort).toBe('One-sided');
  });
});

describe('pathParts', () => {
  it('splits after each slash and keeps every character', () => {
    expect(pathParts('src/a/b.py:3')).toEqual(['src/', 'a/', 'b.py:3']);
    expect(pathParts('x.py').join('')).toBe('x.py');
  });
});

describe('summaries', () => {
  it('says the shared reason plainly when every case has it', () => {
    expect(callSummary(['Hung jury', 'Hung jury'])).toEqual({
      summary: 'Hung jury',
      lead: 'Hung jury',
    });
    expect(callSummary([null]).summary).toBe('Waiting for a person');
  });

  it('averages confidence and copes with none', () => {
    expect(safeSummary([0.9, 1, null])).toBe('≈95% sure');
    expect(safeSummary([null])).toBe('Judged safe');
  });

  it('splits the severity bar in proportion', () => {
    expect(tierShares({ high: 1, medium: 0, low: 3 })).toEqual([
      { tier: 'high', count: 1, pct: 25, x: 0 },
      { tier: 'low', count: 3, pct: 75, x: 25 },
    ]);
    expect(tierShares({ high: 0, medium: 0, low: 0 })).toEqual([]);
    expect(tierWords({ high: 2, medium: 1, low: 0 })).toBe('2 high, 1 medium');
  });
});

describe('deskLine', () => {
  const pile = (count: number) => ({ kind: 'call' as const, count, groups: [] });
  it('reads from the counts', () => {
    expect(deskLine({ total: 48, call: pile(19), safe: pile(29), fixed: pile(0) })).toBe(
      '48 decisions. Most take a second: tick the safe ones on GitHub.',
    );
    expect(deskLine({ total: 5, call: pile(4), safe: pile(1), fixed: pile(0) })).toBe(
      '5 decisions. 4 need a real look; tick the safe ones on GitHub.',
    );
    expect(deskLine({ total: 0, call: pile(0), safe: pile(0), fixed: pile(0) })).toBe(
      'Nothing on the desk this morning.',
    );
    expect(deskLine({ total: 1, call: pile(1), safe: pile(0), fixed: pile(0) })).toBe(
      '1 decision. Each needs a real look.',
    );
  });
});
