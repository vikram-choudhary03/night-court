import { describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import {
  SPARKLINE_POINTS,
  buildSpec,
  caseHeader,
  caseMarkdown,
  casesPerHour,
  closedCount,
  agentDoing,
  feedLine,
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
    const rows = JSON.stringify(buildSpec(state({ docket })));
    const order = [...rows.matchAll(/"value":"(case-\w+)"/g)].map((match) => match[1]);
    expect(order).toEqual(['case-high', 'case-med1', 'case-med2', 'case-low', 'case-none']);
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
      'Bailiff ✓ → Investigator ✓ → Arguments … → Judge · → Tirion fix · → SonarQube gate ·',
    );
  });

  it('drops the fix steps when the verdict needs no fix', () => {
    const safe = entry('a', { status: 'needs_human', verdict: 'SAFE', step: 'judge' });
    expect(stepperText(safe)).toBe(
      'Bailiff ✓ → Investigator ✓ → Arguments ✓ → Judge ✓ → no fix needed',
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
    [{ type: 'case.opened', caseId: 'a' }, 'Bailiff opened "Weak hash (MD5/SHA-1)" in nimotv.py'],
    [
      { type: 'ruling', caseId: 'a', agent: 'judge' },
      'Judge ruled SAFE on "Weak hash (MD5/SHA-1)"',
    ],
    [{ type: 'fix.pr_opened', caseId: 'a', agent: 'fixer' }, 'Tirion opened a fix PR'],
    [{ type: 'verify.passed', caseId: 'a' }, 'SonarQube gate passed'],
    [{ type: 'verify.failed', caseId: 'a' }, 'SonarQube gate failed'],
    [{ type: 'appeal', caseId: 'a' }, 'Appeal: Tirion tries'],
    [{ type: 'hung_jury', caseId: 'a' }, 'Hung jury on'],
    [{ type: 'run.crashed_detected' }, 'Crash detected'],
    [{ type: 'step.resumed', caseId: 'a' }, 'Resumed "Weak hash'],
    [{ type: 'run.finished' }, 'Court adjourned'],
    [{ type: 'heartbeat', summary: 'watch: 40 open issue(s)' }, 'Watch check: 40 open issue(s)'],
    [{ type: 'heartbeat', caseId: 'a' }, 'Re-checked the merged fix'],
    [
      { type: 'step.completed', agent: 'investigator', summary: 'case file with 5 evidence items' },
      'Investigator: case file with 5',
    ],
    [
      {
        type: 'step.completed',
        agent: 'prosecutor',
        caseId: 'a',
        summary: 'prosecution concedes: none',
      },
      'Prosecution conceded',
    ],
    [
      { type: 'step.completed', agent: 'prosecutor', caseId: 'a', summary: 'prosecution: yes' },
      'Prosecution argued',
    ],
    [
      { type: 'step.completed', agent: 'defender', caseId: 'a', summary: 'defense: no' },
      'Defense argued',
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
    expect(spec.elements.header?.props.content).toBe(
      'NIGHT COURT  ·  AI agents judge SonarQube security issues in o/r',
    );
    expect(spec.elements.clock?.props.content).toBe(
      'Running 0:02:05  ·  started 03:30 IST  ·  target 1h (3% done)  ·  AI tokens 2.0k',
    );
    expect(spec.elements.status?.props).toMatchObject({
      content: '● Court in session: Weak hash (MD5/SHA-1) (c.py)',
      tone: 'success',
    });
    expect(spec.elements['tile-fixed-text']?.props.content).toBe('1  PRs merged');
    expect(spec.elements['tile-heard-text']?.props.content).toBe('1/2  cases');
    expect(spec.elements.docket?.props).toMatchObject({
      value: 'b',
      rows: [
        { value: 'a', cells: ['HIGH', 'Weak hash (MD5/SHA-1)', '-', '✓ FIXED #7'] },
        { value: 'b', cells: ['-', 'Weak hash (MD5/SHA-1)', 'c.py', '… arguing'] },
      ],
    });
    expect(spec.elements.feed?.props.content).toBe('03:30  Court adjourned');
    expect(spec.elements.progress?.props).toMatchObject({
      value: 0.5,
      label: 'Progress: 1 of 2 cases done',
    });
  });

  it('builds an empty, narrow screen before any event', () => {
    const spec = buildSpec(initialViewState);
    expect(spec.elements.header?.props.content).toBe(
      'NIGHT COURT  ·  AI agents judge SonarQube security issues',
    );
    expect(spec.elements.clock?.props.content).toBe('Not started yet');
    expect(spec.elements.status?.props.content).toBe('Waiting for the court to open...');
    expect(spec.elements.docket?.props).not.toHaveProperty('value');
    expect(spec.elements.docket?.props.columns).toHaveLength(3);
    expect(spec.elements.feed?.props.content).toBe('Nothing yet.');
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
    expect(buildSpec(view).elements.status?.props.content).toBe(
      '● Docket done, keeping watch: SonarQube re-checked every 10 min (last 03:30 IST, 3 checks)',
    );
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
      tone: 'success',
    });
  });

  it.each([
    ['info', 'primary'],
    ['warn', 'destructive'],
    ['done', 'success'],
  ] as const)('shows a %s banner in the %s tone', (tone, expected) => {
    const spec = buildSpec(state({ banner: { tone, text: 'notice' } }));
    expect(spec.elements.status?.props).toEqual({
      content: 'notice',
      tone: expected,
      bold: true,
      wrap: false,
    });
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

    type TableProps = { columns: { label: string }[]; rows: { cells: string[] }[] };
    const tableOf = (spec: ReturnType<typeof buildSpec>) =>
      spec.elements.agents?.props as TableProps | undefined;
    const tallSpec = buildSpec(view, { columns: 130, rows: 40 });
    expect(tallSpec.elements.root?.children).toContain('agentsBox');
    expect(buildSpec(view, { columns: 130, rows: 24 }).elements.root?.children).not.toContain(
      'agentsBox',
    );
    const wide = tableOf(tallSpec);
    expect(wide?.columns.map((c) => c.label)).toEqual(['Agent', 'Status', 'Model', 'Doing now']);
    expect(wide?.rows[1]?.cells).toEqual([
      'Investigator',
      '● working',
      'm-lite',
      'reading the code and its callers...',
    ]);
    expect(wide?.rows[0]?.cells[2]).toBe('no AI (code)');
    expect(wide?.rows[5]?.cells[2]).toBe('Tirion (Claude)');
    expect(wide?.rows[6]?.cells.slice(1, 3)).toEqual(['· idle', 'no AI (code)']);
    expect(wide?.rows[7]?.cells[2]).toBe('no AI (code)');
    const narrow = tableOf(buildSpec(initialViewState));
    expect(narrow?.columns).toHaveLength(3);
    expect(narrow?.rows[2]?.cells).toEqual(['Prosecutor', '· idle', '-']);
  });
});
