import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import {
  hourTicks,
  meteogram,
  meter,
  nightStrip,
  severityRadius,
  storms,
  verdictSeal,
} from './charts.js';
import { generateReport } from './generate.js';
import { buildRunView } from './model.js';
import { buildNight, openReason } from './night.js';
import { morningSummary } from './issue.js';

const at = (minutes: number) =>
  new Date(Date.parse('2026-12-23T09:30:00Z') + minutes * 60_000).toISOString();

const event = (type: CourtEvent['type'], extra: Partial<CourtEvent> = {}): CourtEvent => ({
  ts: at(0),
  runId: 'run-n',
  agent: 'system',
  type,
  summary: '',
  ...extra,
});

const ruling = (caseId: string, minute: number, verdict: string, reasoning: string) =>
  event('ruling', {
    ts: at(minute),
    caseId,
    agent: 'judge',
    summary: `${verdict} (0.9): other`,
    data: { verdict, confidence: 0.9, reasoning },
  });

const fallback = (minute: number, from: string, reason: string) =>
  event('model.fallback', {
    ts: at(minute),
    caseId: 'a',
    agent: 'defender',
    summary: `defender: ${from} refused`,
    data: { role: 'defender', from, to: 'backup-model', reason },
  });

/** A night with every kind of trouble the report knows. */
const night: CourtEvent[] = [
  event('run.started', { ts: at(0), data: { totalCases: 5 } }),
  ruling('a', 5, 'UNSURE', 'UNSURE: the judge gave no valid ruling.'),
  event('step.completed', {
    ts: at(9),
    caseId: 'b',
    agent: 'defender',
    summary: 'UNSURE: no valid argument was produced',
  }),
  ruling(
    'b',
    10,
    'UNSURE',
    'UNSURE because one side produced no valid argument. The judge had said EXPLOITABLE: creds leak',
  ),
  ruling('c', 20, 'SAFE', 'MD5 is a cache key here.'),
  event('fix.pr_opened', { ts: at(25), caseId: 'd', data: { prNumber: 7 } }),
  event('verify.failed', { ts: at(30), caseId: 'd', summary: 'gate failed' }),
  event('hung_jury', { ts: at(40), caseId: 'd', summary: 'two fixes failed the gate' }),
  ruling('e', 45, 'EXPLOITABLE', 'shell injection'),
  event('fix.pr_opened', { ts: at(46), caseId: 'e', data: { prNumber: 8 } }),
  event('verify.passed', { ts: at(50), caseId: 'e', data: { prNumber: 8 } }),
  fallback(11, 'gemma-x', 'HTTP 503 after 3 retries'),
  fallback(12, 'gemma-x', 'HTTP 503 after 3 retries'),
  fallback(13, 'flash-y', 'HTTP 429, quota spent for 79296s'),
  event('run.crashed_detected', { ts: at(60) }),
  event('heartbeat', { ts: at(70), agent: 'bailiff', summary: 'watch: 5 open issue(s)' }),
  event('case.opened', { ts: at(75), caseId: 'f', summary: 'new one' }),
  event('heartbeat', {
    ts: at(80),
    agent: 'bailiff',
    summary: 'watch: SonarQube could not be read (timeout)',
  }),
  event('heartbeat', { ts: at(90), caseId: 'e', agent: 'verifier', summary: 'fix holds' }),
];

describe('the night', () => {
  const view = buildRunView({ events: night, cases: [], precedents: [] });

  it('says why each open case waits for a person', () => {
    expect(view.night.openReasons).toEqual({
      a: 'unreadable',
      b: 'one_sided',
      d: 'hung',
      f: 'not_reached',
    });
  });

  it('admits every kind of trouble, worst first, with what the court did', () => {
    expect(view.night.troubles.map((t) => [t.kind, t.count])).toEqual([
      ['hung', 1],
      ['gate_failed', 1],
      ['unreadable', 1],
      ['one_sided', 1],
      ['not_reached', 1],
      ['restart', 1],
      ['model_busy', 2],
      ['quota', 1],
      ['sonar_unreachable', 1],
    ]);
    const byKind = new Map(view.night.troubles.map((t) => [t.kind, t]));
    expect(byKind.get('one_sided')?.title).toContain('Agent Defender ×1');
    expect(byKind.get('model_busy')?.title).toContain('gemma-x (×2)');
    expect(byKind.get('model_busy')?.handled).toContain('backup-model');
    expect(byKind.get('quota')?.title).toContain('flash-y (×1)');
    for (const t of view.night.troubles) expect(t.handled.length).toBeGreaterThan(10);
  });

  it('places rulings, fixes, outages, restarts and watch checks on the strip', () => {
    const kinds = view.night.marks.map((m) => m.kind);
    expect(kinds.filter((k) => k === 'outage')).toHaveLength(3);
    expect(kinds).toEqual(
      expect.arrayContaining(['unsure', 'safe', 'exploitable', 'fixed', 'restart', 'watch']),
    );
    // A case's own heartbeat (a merged fix re-checked) is not a watch poll.
    expect(kinds.filter((k) => k === 'watch')).toHaveLength(2);
    expect(view.night.caughtOnWatch).toBe(1);
  });

  it('tells apart the other reasons a ruling was not trusted', () => {
    const base = view.cases.find((c) => c.id === 'a');
    if (base === undefined) throw new Error('missing case a');
    const open = { ...base, outcome: 'needs_human' as const, verdict: 'UNSURE' as const };
    expect(openReason(open, 'UNSURE because the prosecution conceded. x')).toBe('conceded');
    expect(openReason(open, 'UNSURE because the prosecution showed no attack path.')).toBe(
      'no_attack_path',
    );
    expect(openReason(open, 'UNSURE because confidence is below 0.6.')).toBe('low_confidence');
    expect(openReason(open, 'The judge was not sure.')).toBe('court_unsure');
    expect(openReason({ ...open, verdict: 'EXPLOITABLE' }, 'gate failed')).toBe('fix_failed');
  });

  it('is quiet about a clean night', () => {
    const clean = buildNight([event('run.started'), ruling('z', 1, 'SAFE', 'fine')], [], 0);
    expect(clean.troubles).toEqual([]);
    expect(clean.caughtOnWatch).toBe(0);
  });
});

describe('charts', () => {
  it('draws the seal with one arc per outcome present', () => {
    const svg = String(
      verdictSeal(
        [
          { kind: 'fixed', count: 1 },
          { kind: 'safe', count: 3 },
          { kind: 'open', count: 0 },
        ],
        '4 cases',
      ),
    );
    expect(svg.match(/class="arc /g)).toHaveLength(2);
    expect(svg).toContain('>4</text>');
    expect(svg).toContain('aria-label="4 cases"');
  });

  it('ticks full IST hours, thinned to a readable number', () => {
    const start = Date.parse('2026-12-23T09:46:00Z'); // 15:16 IST
    const ticks = hourTicks(start, start + 6.5 * 3_600_000);
    expect(ticks).toHaveLength(6);
    expect(new Date(ticks[0] ?? 0).toISOString()).toBe('2026-12-23T10:30:00.000Z'); // 16:00 IST
    expect(hourTicks(start, start + 48 * 3_600_000, 12).length).toBeLessThanOrEqual(12);
  });

  it('draws no strip for an instant and clamps the meter', () => {
    expect(nightStrip([], at(0), at(0))).toBeNull();
    expect(meter(null)).toBeNull();
    expect(String(meter(1.7))).toContain('class="meter-fill" width="100"');
  });
});

describe('the meteogram', () => {
  const view = buildRunView({ events: night, cases: [], precedents: [] });

  it('draws each crash as a hatched gap, its length written above', () => {
    const svg = String(meteogram(view.night, at(0), at(90)));
    expect(view.night.gaps).toHaveLength(1);
    expect(svg).toContain('fill="url(#mg-hatch)"');
    expect(svg).toContain('Offline 47m');
    expect(svg).toContain('resumed from checkpoint');
    expect(svg).toContain(
      'aria-label="The night from 15:00 to 16:30 IST: 4 verdicts, 1 fixed, 3 model outages, offline 47m"',
    );
  });

  it('sizes a verdict by its case’s severity', () => {
    const base = view.cases.find((c) => c.id === 'c');
    if (base === undefined) throw new Error('missing case c');
    const marks = buildNight(
      [ruling('c', 5, 'SAFE', 'fine'), ruling('g', 40, 'SAFE', 'fine')],
      [
        { ...base, id: 'c', severity: 'BLOCKER' },
        { ...base, id: 'g', severity: 'LOW' },
      ],
      0,
    );
    expect(marks.marks.map((m) => m.severity)).toEqual(['BLOCKER', 'LOW']);
    expect(severityRadius('BLOCKER')).toBeGreaterThan(severityRadius('MEDIUM'));
    expect(severityRadius('MEDIUM')).toBeGreaterThan(severityRadius('LOW'));
    const svg = String(meteogram(marks, at(0), at(60)));
    expect(svg).toContain(`r="${severityRadius('BLOCKER')}"`);
    expect(svg).toContain(`r="${severityRadius('LOW')}"`);
  });

  it('joins model outages less than ten minutes apart into one storm', () => {
    const min = 60_000;
    expect(storms([0, 5 * min, 9 * min, 30 * min]).map((s) => s.length)).toEqual([3, 1]);
    const svg = String(meteogram(view.night, at(0), at(90)));
    expect(svg).toContain('<title>3 refused calls</title>');
  });

  it('draws nothing for an empty span', () => {
    expect(meteogram(view.night, at(10), at(10))).toBeNull();
    expect(meteogram(view.night, at(10), at(5))).toBeNull();
  });
});

describe('the morning docket page', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'night-test-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('greets, confesses what went wrong, and draws the night', async () => {
    const report = await generateReport({ events: night, cases: [], precedents: [] }, dir);
    const page = await readFile(join(dir, 'index.html'), 'utf8');
    expect(page).toContain('Overnight in <strong>');
    expect(page).toContain('Warnings <span class="count">9</span>');
    expect(page).toContain('href="#warnings">What went wrong (9)</a>');
    expect(page).toContain('<span class="level">Red</span>');
    expect(page).toContain('What the court did: ');
    expect(page).toContain('role="img"');
    expect(page).toContain('Judge’s answer unreadable');
    expect(page).toContain('One-sided hearing');
    expect(page).toContain('The judge leaned EXPLOITABLE: creds leak');
    expect(page).toContain('1 new finding caught on watch');
    expect(page).toContain('fixed overnight');
    expect(report.troubles).toHaveLength(9);
  });

  it('folds long lists without a script', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ruling(`s${i}`, i, 'SAFE', 'fine'));
    await generateReport(
      { events: [event('run.started'), ...many], cases: [], precedents: [] },
      dir,
    );
    const page = await readFile(join(dir, 'index.html'), 'utf8');
    expect(page).toContain('<summary>Show 4 more</summary>');
    expect(page).toContain('Nothing went wrong.');
    expect(page).not.toContain('<script');
  });
});

describe('the docket issue summary', () => {
  it('opens with the night and what went wrong, as inert text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'night-issue-'));
    try {
      const report = await generateReport({ events: night, cases: [], precedents: [] }, dir);
      const lines = morningSummary(report);
      expect(lines[0]).toMatch(/^\*\*Good morning\. Overnight forecast: .+\.\*\*$/);
      expect(morningSummary(report, 'o/r')[0]).toContain('Overnight forecast for o/r: ');
      expect(lines.some((l) => l.startsWith('- Fixed: '))).toBe(true);
      expect(lines.some((l) => l.includes('0 findings closed by an agent'))).toBe(true);
      expect(lines).toContain('**What went wrong**');
      expect(lines.filter((l) => l.startsWith('- ⚠ '))).toHaveLength(5);
      expect(lines).toContain('- …and 4 more on the docket site');
      expect(morningSummary({ ...report, troubles: [] })).toContain(
        '**What went wrong:** nothing. We checked.',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
