import { describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import {
  PALETTE,
  SPARKLINE_POINTS,
  buildSpec,
  caseHeader,
  caseMarkdown,
  casePanelTitle,
  casesPerHour,
  clip,
  closedCount,
  agentDoing,
  docketWindow,
  feedCells,
  feedLine,
  fit,
  lineCount,
  moveSelection,
  outcomeColor,
  severityColor,
  shareLines,
  stepCells,
  formatDuration,
  formatHours,
  formatIst,
  formatTokens,
  runTimeMs,
  stepperText,
  tally,
  totalCount,
} from './spec.js';
import { initialViewState, type DocketEntry, type ViewState } from './state.js';

const START = Date.parse('2026-12-21T22:00:00Z');
const MINUTE = 60_000;

function entry(caseId: string, extra: Partial<DocketEntry> = {}): DocketEntry {
  return { caseId, rule: 'python:S4790', status: 'open', appeals: 0, transcript: [], ...extra };
}

function state(extra: Partial<ViewState>): ViewState {
  return { ...initialViewState, startedAt: START, lastEventAt: START, ...extra };
}

describe('formatters', () => {
  it('formats durations as h:mm:ss and clamps bad input to zero', () => {
    expect(formatDuration(0)).toBe('0:00:00');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
    expect(formatDuration(-5)).toBe('0:00:00');
    expect(formatDuration(undefined)).toBe('0:00:00');
  });

  it('formats token counts compactly', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(12_345)).toBe('12.3k');
    expect(formatTokens(4_560_000)).toBe('4.56M');
  });
});

describe('docket order', () => {
  it('lists the worst severity first and keeps arrival order within one', () => {
    const docket = [
      entry('case-low', { severity: 'LOW' }),
      entry('case-none'),
      entry('case-med1', { severity: 'MEDIUM' }),
      entry('case-high', { severity: 'HIGH' }),
      entry('case-med2', { severity: 'MEDIUM' }),
    ];
    const order = docketWindow(state({ docket }), 10).map((row) => row.caseId);
    expect(order).toEqual(['case-high', 'case-med1', 'case-med2', 'case-low', 'case-none']);
  });

  it('keeps the case in court in view when the docket is longer than the panel', () => {
    const docket = Array.from({ length: 10 }, (_, index) => entry(`c${index}`));
    const ids = (currentCaseId?: string) =>
      docketWindow(state({ docket, ...(currentCaseId ? { currentCaseId } : {}) }), 4).map(
        (row) => row.caseId,
      );
    expect(ids()).toEqual(['c0', 'c1', 'c2', 'c3']);
    expect(ids('c5')).toEqual(['c3', 'c4', 'c5', 'c6']);
    expect(ids('c9')).toEqual(['c6', 'c7', 'c8', 'c9']);
  });
});

describe('text fitting', () => {
  it('cuts text to its cell with an ellipsis and leaves a space for the next cell', () => {
    expect(fit('short', 10)).toBe('short');
    expect(fit('a long issue title', 10)).toBe('a long i…');
    expect(fit('abc', 2)).toBe('a');
    expect(fit('anything', 0)).toBe('anything');
  });

  it('estimates wrapped lines and shares lines, earlier texts first', () => {
    expect(lineCount('', 40)).toBe(1);
    expect(lineCount('x'.repeat(100), 40)).toBe(3);
    expect(shareLines([3, 1, 2], 4)).toEqual([2, 1, 1]);
    expect(shareLines([1, 1], 10)).toEqual([1, 1]);
    expect(shareLines([2], -3)).toEqual([0]);
  });

  it('clips long words to the lines they get', () => {
    const words = 'word '.repeat(40).trim();
    expect(clip('short', 40, 1)).toBe('short');
    expect(clip(words, 40, 1)).toMatch(/^word( word)*…$/);
    expect(clip(words, 40, 1).length).toBeLessThanOrEqual(40);
    expect(clip(words, 40, 2).length).toBeLessThanOrEqual(56);
    expect(clip('x'.repeat(80), 40, 1)).toBe(`${'x'.repeat(38)}…`);
  });
});

describe('colours', () => {
  it('colours severities, outcomes and steps by meaning', () => {
    expect(severityColor('BLOCKER')).toBe(PALETTE.pink);
    expect(severityColor('HIGH')).toBe(PALETTE.orange);
    expect(severityColor(undefined)).toBe(PALETTE.grey);
    expect(outcomeColor(entry('a', { status: 'fixed' }))).toBe(PALETTE.green);
    expect(outcomeColor(entry('a', { status: 'hung_jury' }))).toBe(PALETTE.red);
    expect(outcomeColor(entry('a', { status: 'needs_human' }))).toBe(PALETTE.grey);
    expect(outcomeColor(entry('a', { status: 'needs_human', verdict: 'SAFE' }))).toBe(
      PALETTE.green,
    );
    expect(outcomeColor(entry('a', { status: 'needs_human', verdict: 'UNSURE' }))).toBe(
      PALETTE.yellow,
    );
    expect(outcomeColor(entry('a', { status: 'in_progress', verdict: 'EXPLOITABLE' }))).toBe(
      PALETTE.red,
    );
    expect(
      outcomeColor(entry('a', { status: 'in_progress', verdict: 'EXPLOITABLE', step: 'fix' })),
    ).toBe(PALETTE.magenta);
    expect(outcomeColor(entry('a', { status: 'in_progress', step: 'argue' }))).toBe(PALETTE.blue);
    const steps = stepCells(entry('a', { status: 'in_progress', step: 'argue' }));
    expect(steps.map((cell) => [cell.text, cell.fg])).toEqual([
      ['Issue Fetcher ✓', PALETTE.green],
      ['→', PALETTE.grey],
      ['Investigator ✓', PALETTE.green],
      ['→', PALETTE.grey],
      ['Arguments …', PALETTE.blue],
      ['→', PALETTE.grey],
      ['Judge ·', PALETTE.grey],
      ['→', PALETTE.grey],
      ['Tirion fix ·', PALETTE.grey],
      ['→', PALETTE.grey],
      ['SonarQube gate ·', PALETTE.grey],
    ]);
  });
});

describe('derived numbers', () => {
  it('measures run time between the first and the latest event', () => {
    expect(runTimeMs(state({ lastEventAt: START + 90_000 }))).toBe(90_000);
    expect(runTimeMs(initialViewState)).toBe(0);
  });

  it('counts closed cases and the larger of announced and seen totals', () => {
    const docket = [
      entry('a', { status: 'fixed' }),
      entry('b'),
      entry('c', { status: 'hung_jury' }),
    ];
    expect(closedCount(state({ docket }))).toBe(2);
    expect(totalCount(state({ docket, totalCases: 5 }))).toBe(5);
    expect(totalCount(state({ docket, totalCases: 1 }))).toBe(3);
  });

  it('has no rate before any case closes', () => {
    expect(casesPerHour(state({}))).toEqual([]);
    expect(casesPerHour(initialViewState)).toEqual([]);
  });

  it('samples cases per hour evenly across the run', () => {
    const closed = state({
      lastEventAt: START + 60 * MINUTE,
      closedAt: [START + 30 * MINUTE, START + 60 * MINUTE],
    });
    const rates = casesPerHour(closed, 4);
    expect(rates).toEqual([0, 2, 1.3, 2]);
    expect(casesPerHour(closed)).toHaveLength(SPARKLINE_POINTS);
  });

  it('counts the first minute as a full minute', () => {
    const early = state({ lastEventAt: START + 1000, closedAt: [START + 1000] });
    expect(casesPerHour(early, 1)).toEqual([60]);
  });
});

describe('time formatters', () => {
  it('formats India time and hour targets', () => {
    expect(formatIst(START)).toBe('03:30');
    expect(formatHours(6.5)).toBe('6h 30m');
    expect(formatHours(6)).toBe('6h');
    expect(formatHours(0.75)).toBe('45m');
  });
});

describe('tally', () => {
  it('counts each outcome once, and paused cases are not judged', () => {
    const counts = tally(
      state({
        totalCases: 7,
        docket: [
          entry('a', { status: 'fixed', verdict: 'EXPLOITABLE', prNumber: 3 }),
          entry('b', { status: 'needs_human', verdict: 'SAFE' }),
          entry('c', { status: 'needs_human', verdict: 'UNSURE' }),
          entry('d', { status: 'needs_human' }),
          entry('e', { status: 'hung_jury', verdict: 'EXPLOITABLE' }),
          entry('f', { status: 'in_progress', verdict: 'EXPLOITABLE', step: 'fix' }),
        ],
      }),
    );
    expect(counts).toEqual({
      heard: 4,
      total: 7,
      fixed: 1,
      safe: 1,
      unsure: 1,
      exploitable: 1,
      paused: 1,
      hung: 1,
    });
  });
});

describe('stepperText', () => {
  it('marks done, current and later steps', () => {
    expect(stepperText(entry('a', { status: 'in_progress', step: 'argue' }))).toBe(
      'Issue Fetcher ✓ → Investigator ✓ → Arguments … → Judge · → Tirion fix · → SonarQube gate ·',
    );
  });

  it('drops the fix steps when the verdict needs no fix', () => {
    const safe = entry('a', { status: 'needs_human', verdict: 'SAFE', step: 'judge' });
    expect(stepperText(safe)).toBe(
      'Issue Fetcher ✓ → Investigator ✓ → Arguments ✓ → Judge ✓ → no fix needed',
    );
  });

  it('shows where a paused case stopped', () => {
    const paused = entry('a', { status: 'needs_human', step: 'argue' });
    expect(stepperText(paused)).toContain('Arguments ✗ paused → Judge ·');
  });
});

describe('case panel', () => {
  it('waits when there is no current case', () => {
    expect(caseHeader(initialViewState)).toBe('Waiting for the first case...');
    expect(caseMarkdown(initialViewState)).toBe('');
  });

  it('names the issue in plain words with its file and rule', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [entry('a', { severity: 'HIGH', file: 'src/x/nimotv.py', step: 'investigate' })],
    });
    expect(caseHeader(view).split('\n').slice(0, 2)).toEqual([
      'Weak hash (MD5/SHA-1)  ·  HIGH',
      'nimotv.py  ·  SonarQube rule python:S4790',
    ]);
    expect(caseMarkdown(view)).toContain('gathering evidence');
  });

  it('shows both sides, the verdict with its reason, the fix and what comes next', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [
        entry('a', {
          status: 'fixed',
          verdict: 'EXPLOITABLE',
          confidence: 0.834,
          reasoning: 'Attacker controls the input.',
          prosecution: 'Reachable from a fork PR.',
          defense: 'Only maintainers run it.',
          prNumber: 42,
          appeals: 1,
        }),
      ],
    });
    const text = caseMarkdown(view);
    expect(text).toContain('**Prosecution:** Reachable from a fork PR.');
    expect(text).toContain('**Defense:** Only maintainers run it.');
    expect(text).toContain('**Judge: EXPLOITABLE (83% sure).** Attacker controls the input.');
    expect(text).toContain("**Tirion's fix:** PR #42, 1 appeal(s)");
    expect(text).toContain('→ Fixed: the PR passed the SonarQube gate');
  });

  it('says when the prosecution concedes and when a SAFE case waits for a human', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [
        entry('a', {
          status: 'needs_human',
          verdict: 'SAFE',
          prosecution: 'No attack path.',
          conceded: true,
        }),
      ],
    });
    const text = caseMarkdown(view);
    expect(text).toContain('**Prosecution concedes:** No attack path.');
    expect(text).toContain('**Judge: SAFE.**');
    expect(text).toContain('morning docket');
  });

  it('explains a paused case in plain words', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [entry('a', { status: 'needs_human', failure: 'provider failed: 429 quota' })],
    });
    expect(caseMarkdown(view)).toContain('**Paused:** AI model daily limit reached.');
  });

  it('says what a hung jury means', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [entry('a', { status: 'hung_jury', verdict: 'EXPLOITABLE' })],
    });
    expect(caseMarkdown(view)).toContain('Hung jury');
  });
});

describe('feedLine', () => {
  const opened = state({
    docket: [entry('a', { file: 'src/plugins/nimotv.py', verdict: 'SAFE' })],
  });
  const line = (event: Partial<CourtEvent>) =>
    feedLine(opened, {
      at: START,
      event: { ts: '', runId: 'r', agent: 'bailiff', type: 'cost', summary: '', ...event },
    });

  it.each<[Partial<CourtEvent>, string]>([
    [
      { type: 'run.started', summary: 'night court is in session: 3 case(s) on the docket' },
      'Court opened: 3 case(s) on the docket',
    ],
    [
      { type: 'case.opened', caseId: 'a' },
      'Agent Issue Fetcher opened "Weak hash (MD5/SHA-1)" in nimotv.py',
    ],
    [
      { type: 'ruling', caseId: 'a', agent: 'judge' },
      'Agent Judge ruled SAFE on "Weak hash (MD5/SHA-1)"',
    ],
    [
      { type: 'fix.pr_opened', caseId: 'a', agent: 'fixer' },
      'Agent Fixer (Tirion) opened a fix PR',
    ],
    [{ type: 'verify.passed', caseId: 'a' }, 'SonarQube gate passed'],
    [{ type: 'verify.failed', caseId: 'a' }, 'SonarQube gate failed'],
    [{ type: 'appeal', caseId: 'a' }, 'Appeal: Tirion tries'],
    [{ type: 'hung_jury', caseId: 'a' }, 'Hung jury on'],
    [{ type: 'run.crashed_detected' }, 'Crash detected'],
    [{ type: 'step.resumed', caseId: 'a' }, 'Resumed "Weak hash'],
    [{ type: 'run.finished' }, 'Court adjourned'],
    [
      { type: 'model.fallback', agent: 'judge', data: { to: 'gemini-x' } },
      'Agent Judge: AI model unavailable, switching to gemini-x',
    ],
    [
      { type: 'model.fallback', agent: 'judge', data: { to: null } },
      'AI model unavailable, no backup model is left',
    ],
    [{ type: 'heartbeat', summary: 'watch: 40 open issue(s)' }, 'Watch check: 40 open issue(s)'],
    [{ type: 'heartbeat', caseId: 'a' }, 'Re-checked the merged fix'],
    [
      { type: 'step.completed', agent: 'investigator', summary: 'case file with 5 evidence items' },
      'Agent Investigator: case file with 5',
    ],
    [
      {
        type: 'step.completed',
        agent: 'prosecutor',
        caseId: 'a',
        summary: 'prosecution concedes: none',
      },
      'Agent Prosecutor conceded',
    ],
    [
      { type: 'step.completed', agent: 'prosecutor', caseId: 'a', summary: 'prosecution: yes' },
      'Agent Prosecutor argued',
    ],
    [
      { type: 'step.completed', agent: 'defender', caseId: 'a', summary: 'defense: no' },
      'Agent Defender argued',
    ],
    [
      { type: 'step.completed', agent: 'system', caseId: 'a', summary: 'failed: 503 high demand' },
      'Paused "Weak hash (MD5/SHA-1)": AI model busy',
    ],
    [{ type: 'handoff', summary: 'other' }, 'other'],
  ])('tells %o as a sentence', (event, expected) => {
    expect(line(event)).toContain(expected);
    expect(line(event).startsWith('03:30  ')).toBe(true);
  });
});

type BuiltSpec = ReturnType<typeof buildSpec>;

/** The words of a coloured row: its cells' text in order. */
function cells(spec: BuiltSpec, id: string): string[] {
  return (spec.elements[id]?.children ?? []).map((child) =>
    String(spec.elements[child]?.props.content ?? ''),
  );
}

/** The colours of a coloured row's cells, in order. */
function colours(spec: BuiltSpec, id: string): unknown[] {
  return (spec.elements[id]?.children ?? []).map((child) => spec.elements[child]?.props.fg);
}

describe('buildSpec', () => {
  it('builds the title, clock, tiles, docket, case panel, feed and progress', () => {
    const view = state({
      runId: 'run-1',
      lastEventAt: START + 125_000,
      totalCases: 2,
      currentCaseId: 'b',
      docket: [
        entry('a', { status: 'fixed', verdict: 'EXPLOITABLE', prNumber: 7, severity: 'HIGH' }),
        entry('b', { status: 'in_progress', step: 'argue', file: 'a/b/c.py' }),
      ],
      closedAt: [START + 100_000],
      inputTokens: 1500,
      outputTokens: 500,
      eventCount: 9,
      feed: [
        {
          at: START,
          event: { ts: '', runId: 'r', agent: 'bailiff', type: 'run.finished', summary: '' },
        },
      ],
    });
    const spec = buildSpec(view, { repo: 'o/r', targetHours: 1, columns: 120 });
    expect(spec.root).toBe('root');
    expect(cells(spec, 'header').join('')).toBe(
      '▌NIGHT COURT  AI agents judge SonarQube security issues in o/r',
    );
    expect(spec.elements.clock?.props.content).toBe(
      'Running 0:02:05  ·  started 03:30 IST  ·  target 1h (3% done)  ·  AI tokens 2.0k',
    );
    expect(spec.elements.status?.props).toMatchObject({
      content: '● Court in session: Weak hash (MD5/SHA-1) (c.py)',
      fg: PALETTE.green,
    });
    expect(cells(spec, 'tile-fixed-text')).toEqual(['1', 'PRs merged']);
    expect(colours(spec, 'tile-fixed-text')[0]).toBe(PALETTE.green);
    expect(colours(spec, 'tile-hung-text')[0]).toBe(PALETTE.grey);
    expect(cells(spec, 'tile-heard-text')).toEqual(['1/2', 'cases']);
    expect(cells(spec, 'docket-head')).toEqual(['Sev', 'Issue', 'File', 'Outcome']);
    expect(cells(spec, 'docket-row-0')).toEqual([
      'HIGH',
      'Weak hash (MD5/SHA-1)',
      '-',
      '✓ FIXED #7',
    ]);
    expect(colours(spec, 'docket-row-0')).toEqual([
      PALETTE.orange,
      PALETTE.white,
      PALETTE.grey,
      PALETTE.green,
    ]);
    expect(cells(spec, 'docket-row-1')).toEqual([
      '-',
      'Weak hash (MD5/SHA-1)',
      'c.py',
      '… arguing',
    ]);
    expect(spec.elements['docket-row-1']?.props.bg).toBe(PALETTE.rowBg);
    expect(spec.elements['docket-row-0']?.props).not.toHaveProperty('bg');
    expect(cells(spec, 'case-title')).toEqual(['Weak hash (MD5/SHA-1)', '?']);
    expect(spec.elements['case-steps']?.props.content).toContain('Arguments …');
    expect(cells(spec, 'case-working-label')).toEqual([
      '▍The investigator is gathering evidence...',
    ]);
    expect(cells(spec, 'feed-0')).toEqual(['03:30', 'Court adjourned']);
    expect(colours(spec, 'feed-0')[1]).toBe(PALETTE.gold);
    expect(spec.elements.progress?.props).toMatchObject({
      value: 0.5,
      label: 'Progress: 1 of 2 cases done',
    });
  });

  it('builds an empty, narrow screen before any event', () => {
    const spec = buildSpec(initialViewState);
    expect(cells(spec, 'header').join('')).toBe(
      '▌NIGHT COURT  AI agents judge SonarQube security issues',
    );
    expect(spec.elements.clock?.props.content).toBe('Not started yet');
    expect(spec.elements.status?.props.content).toBe('Waiting for the court to open...');
    expect(spec.elements['docket-empty']?.props.content).toBe('No cases yet.');
    expect(cells(spec, 'docket-head')).toEqual(['Sev', 'Issue', 'Outcome']);
    expect(spec.elements['case-wait']?.props.content).toBe('Waiting for the first case...');
    expect(spec.elements['feed-empty']?.props.content).toBe('Nothing yet.');
    expect(spec.elements.progress?.props.value).toBe(0);
  });

  it('says when the docket is done and the court keeps watch', () => {
    const view = state({
      totalCases: 1,
      docket: [entry('a', { status: 'needs_human', verdict: 'SAFE' })],
      watchPolls: 3,
      lastWatchAt: START,
      eventCount: 5,
    });
    expect(buildSpec(view).elements.status?.props).toMatchObject({
      content:
        '● Docket done, keeping watch: SonarQube re-checked every 10 min (last 03:30 IST, 3 checks)',
      fg: PALETTE.cyan,
    });
  });

  it('sums up a finished run the way the tiles count', () => {
    const view = state({
      totalCases: 2,
      finished: true,
      banner: { tone: 'done', text: 'court adjourned: 2 case(s) heard, 1 failed' },
      docket: [
        entry('a', { status: 'needs_human', verdict: 'SAFE' }),
        entry('b', { status: 'needs_human' }),
      ],
    });
    expect(buildSpec(view).elements.status?.props).toMatchObject({
      content: '■ Court adjourned: 1 of 2 judged, 1 paused',
      fg: PALETTE.green,
    });
  });

  it.each([
    ['info', PALETTE.cyan],
    ['warn', PALETTE.red],
    ['done', PALETTE.green],
  ] as const)('shows a %s banner in its colour', (tone, expected) => {
    const spec = buildSpec(state({ banner: { tone, text: 'notice' } }));
    expect(spec.elements.status?.props).toEqual({
      content: 'notice',
      fg: expected,
      bold: true,
      wrap: false,
    });
  });

  it('shows the verdict first, then both sides, fitted to the panel', () => {
    const long = 'a reason with many words '.repeat(12).trim();
    const view = state({
      currentCaseId: 'a',
      docket: [
        entry('a', {
          status: 'in_progress',
          step: 'fix',
          severity: 'BLOCKER',
          verdict: 'EXPLOITABLE',
          confidence: 0.8,
          reasoning: long,
          prosecution: 'input reaches the hash',
          conceded: true,
          defense: long,
          prNumber: 12,
          appeals: 1,
        }),
      ],
    });
    const spec = buildSpec(view, { columns: 160, rows: 40 });
    const keys = (spec.elements.caseBox?.children ?? []).filter((id) => id.endsWith('-label'));
    expect(keys).toEqual([
      'case-judge-label',
      'case-pros-label',
      'case-def-label',
      'case-fix-label',
    ]);
    expect(cells(spec, 'case-judge-label')).toEqual(['▍JUDGE ▸', 'EXPLOITABLE', '(80% sure)']);
    expect(colours(spec, 'case-judge-label')[1]).toBe(PALETTE.red);
    expect(cells(spec, 'case-pros-label')).toEqual(['▍PROSECUTION CONCEDES']);
    expect(cells(spec, 'case-fix-label')).toEqual(['▍TIRION FIX ▸ PR #12, 1 appeal(s)']);
    expect(cells(spec, 'case-title')).toEqual(['Weak hash (MD5/SHA-1)', 'BLOCKER']);
    expect(String(spec.elements['case-judge']?.props.content)).toMatch(/…$/);
    expect(spec.elements['case-next']).toBeUndefined();

    const small = buildSpec(view, { columns: 100, rows: 18 });
    expect(small.elements['case-gap']).toBeUndefined();
    expect(small.elements['case-judge']).toBeUndefined();
    expect(small.elements['case-judge-label']).toBeDefined();
  });

  it('wraps the steps in one colour when they do not fit on a line', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [entry('a', { status: 'in_progress', step: 'judge' })],
    });
    const spec = buildSpec(view, { columns: 80, rows: 24 });
    expect(spec.elements['case-steps']?.props).toMatchObject({ fg: PALETTE.cyan, wrap: true });
  });

  it('puts a paused case first in red with its reason', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [entry('a', { status: 'needs_human', step: 'argue', failure: '429 quota' })],
    });
    const spec = buildSpec(view, { columns: 160, rows: 40 });
    expect(cells(spec, 'case-paused-label')).toEqual(['▍PAUSED ▸ AI model daily limit reached']);
    expect(colours(spec, 'case-paused-label')).toEqual([PALETTE.red]);
  });
});

describe('feed colours', () => {
  const feedView = state({
    docket: [
      entry('s', { verdict: 'SAFE' }),
      entry('x', { verdict: 'EXPLOITABLE' }),
      entry('u', { verdict: 'UNSURE' }),
    ],
  });
  it.each<[Partial<CourtEvent>, string]>([
    [{ type: 'ruling', caseId: 's' }, PALETTE.green],
    [{ type: 'ruling', caseId: 'x' }, PALETTE.red],
    [{ type: 'ruling', caseId: 'u' }, PALETTE.yellow],
    [{ type: 'fix.pr_opened', caseId: 'x' }, PALETTE.magenta],
    [{ type: 'appeal', caseId: 'x' }, PALETTE.magenta],
    [{ type: 'verify.passed', caseId: 'x' }, PALETTE.green],
    [{ type: 'verify.failed', caseId: 'x' }, PALETTE.red],
    [{ type: 'hung_jury', caseId: 'x' }, PALETTE.red],
    [{ type: 'step.completed', agent: 'system', caseId: 'x', summary: '429' }, PALETTE.red],
    [{ type: 'heartbeat', summary: 'watch: 3' }, PALETTE.cyan],
    [{ type: 'step.resumed', caseId: 'x' }, PALETTE.cyan],
    [{ type: 'model.fallback' }, PALETTE.yellow],
    [{ type: 'run.started', summary: 'x' }, PALETTE.gold],
    [{ type: 'case.opened', caseId: 'x' }, PALETTE.white],
  ])('colours %o', (extra, colour) => {
    const event: CourtEvent = {
      ts: '',
      runId: 'r',
      agent: 'judge',
      type: 'ruling',
      summary: '',
      ...extra,
    };
    const [time, text] = feedCells(feedView, { at: START, event });
    expect(time).toMatchObject({ text: '03:30', fg: PALETTE.grey });
    expect(text?.fg).toBe(colour);
  });
});

describe('agents panel', () => {
  it('says what each agent is doing in plain words', () => {
    const view = state({
      agents: {
        bailiff: { status: 'done', text: 'watch: 3 open', at: START },
        investigator: { status: 'working', text: '', at: START, model: 'm-lite' },
        prosecutor: { status: 'done', text: 'prosecution concedes: no path', at: START },
        defender: { status: 'failed', text: '503 high demand', at: START },
        judge: { status: 'waiting', text: '', at: START },
        clerk: { status: 'done', text: '', at: START },
        reporter: { status: 'done', text: 'court reporter (stub): 3 of 3', at: START },
      },
    });
    expect(agentDoing(view, 'bailiff')).toBe('watch check: 3 open');
    expect(agentDoing(view, 'investigator')).toBe('reading the code and its callers...');
    expect(agentDoing(view, 'prosecutor')).toBe('concedes: no path');
    expect(agentDoing(view, 'defender')).toBe('AI model busy');
    expect(agentDoing(view, 'judge')).toBe('waiting for its turn');
    expect(agentDoing(view, 'clerk')).toBe('done');
    expect(agentDoing(view, 'reporter')).toBe('summary: 3 of 3');
    expect(agentDoing(view, 'fixer')).toBe('called only for EXPLOITABLE verdicts');
    expect(agentDoing(view, 'verifier')).toBe('-');

    const tall = buildSpec(view, { columns: 130, rows: 40 });
    expect(tall.elements.root?.children).toContain('agentsBox');
    expect(buildSpec(view, { columns: 130, rows: 24 }).elements.root?.children).not.toContain(
      'agentsBox',
    );
    expect(cells(tall, 'agents-head')).toEqual(['Agent', 'Status', 'AI model', 'Doing now']);
    expect(cells(tall, 'agent-investigator')).toEqual([
      'Agent Investigator',
      '● working',
      'm-lite',
      'reading the code and its callers...',
    ]);
    expect(colours(tall, 'agent-investigator').slice(1, 3)).toEqual([PALETTE.blue, PALETTE.cyan]);
    expect(tall.elements['agent-investigator']?.props.bg).toBe(PALETTE.rowBg);
    expect(colours(tall, 'agent-defender')).toEqual([
      PALETTE.white,
      PALETTE.red,
      PALETTE.grey,
      PALETTE.red,
    ]);
    expect(cells(tall, 'agent-bailiff')[2]).toBe('no AI (code)');
    expect(colours(tall, 'agent-bailiff')[2]).toBe(PALETTE.grey);
    expect(cells(tall, 'agent-fixer')[2]).toBe('Tirion (Claude)');
    expect(colours(tall, 'agent-fixer')[2]).toBe(PALETTE.magenta);
    expect(cells(tall, 'agent-verifier').slice(1, 3)).toEqual(['· idle', 'no AI (code)']);
    expect(cells(tall, 'agent-clerk')[2]).toBe('no AI (code)');
    const narrow = buildSpec(initialViewState, { columns: 80, rows: 40 });
    expect(cells(narrow, 'agents-head')).toHaveLength(3);
    expect(cells(narrow, 'agent-prosecutor')).toEqual(['Agent Prosecutor', '· idle', '-']);
  });
});

describe('browsing history', () => {
  const docket = [
    entry('low', { severity: 'LOW', status: 'needs_human', verdict: 'SAFE', reasoning: 'fine' }),
    entry('high', { severity: 'HIGH', status: 'in_progress', step: 'argue' }),
  ];
  const view = state({ docket, currentCaseId: 'high', eventCount: 4 });

  it('moves through the docket worst first and stops at the ends', () => {
    expect(moveSelection(view, undefined, 1)).toBe('low');
    expect(moveSelection(view, 'low', 1)).toBe('low');
    expect(moveSelection(view, 'low', -1)).toBe('high');
    expect(moveSelection(view, 'high', -1)).toBe('high');
    expect(moveSelection(state({ docket }), undefined, 1)).toBe('high');
    expect(moveSelection(state({ docket }), undefined, -1)).toBe('low');
    expect(moveSelection(state({}), undefined, 1)).toBeUndefined();
  });

  it('titles the panel live or with the picked case', () => {
    expect(casePanelTitle(view, false)).toBe('Now in court  (↑↓ see other cases)');
    expect(casePanelTitle(state({ docket: docket.slice(0, 1) }), false)).toBe('Now in court');
    expect(casePanelTitle({ ...view, currentCaseId: 'low' }, true)).toBe(
      'Case 2 of 2  (↑↓ browse · f follow live)',
    );
  });

  it('shows a picked case in the panel and keeps the status line on the live case', () => {
    const spec = buildSpec(view, { columns: 160, rows: 40, selectedCaseId: 'low' });
    expect(spec.elements.caseBox?.props.title).toBe('Case 2 of 2  (↑↓ browse · f follow live)');
    expect(spec.elements['case-judge']?.props.content).toBe('fine');
    expect(spec.elements['docket-row-1']?.props.bg).toBe(PALETTE.rowBg);
    expect(String(spec.elements.status?.props.content)).toContain('Court in session');
    const unknown = buildSpec(view, { columns: 160, rows: 40, selectedCaseId: 'gone' });
    expect(unknown.elements.caseBox?.props.title).toBe('Now in court  (↑↓ see other cases)');
  });
});
