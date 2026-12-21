import { describe, expect, it } from 'vitest';
import {
  SPARKLINE_POINTS,
  buildSpec,
  caseMarkdown,
  casesPerHour,
  closedCount,
  formatDuration,
  formatTokens,
  runTimeMs,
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

describe('caseMarkdown', () => {
  it('waits when there is no current case', () => {
    expect(caseMarkdown(initialViewState)).toContain('Waiting for the first case');
  });

  it('shows rule and step before any arguments', () => {
    const view = state({ docket: [entry('a', { step: 'argue' })], currentCaseId: 'a' });
    expect(caseMarkdown(view)).toBe('**python:S4790** - step argue\n\n_No arguments yet._');
  });

  it('lists verdict, PR, appeals and who said what', () => {
    const view = state({
      currentCaseId: 'a',
      docket: [
        entry('a', {
          verdict: 'EXPLOITABLE',
          confidence: 0.834,
          prNumber: 42,
          appeals: 1,
          transcript: [
            { agent: 'prosecutor', text: 'Guilty.' },
            { agent: 'judge', text: 'Agreed.' },
          ],
        }),
      ],
    });
    expect(caseMarkdown(view)).toBe(
      '**python:S4790** - step - - EXPLOITABLE (83%) - PR #42 - appeals 1\n\n' +
        '- **Prosecutor:** Guilty.\n- **Judge:** Agreed.',
    );
  });

  it('leaves the confidence out when the ruling has none', () => {
    const view = state({ currentCaseId: 'a', docket: [entry('a', { verdict: 'SAFE' })] });
    expect(caseMarkdown(view)).toContain('- SAFE\n');
  });
});

describe('buildSpec', () => {
  it('builds header, status, docket, case panel, meter and sparkline', () => {
    const view = state({
      runId: 'run-1',
      lastEventAt: START + 125_000,
      totalCases: 2,
      currentCaseId: 'b',
      docket: [entry('a', { status: 'fixed', verdict: 'EXPLOITABLE' }), entry('b')],
      closedAt: [START + 100_000],
      inputTokens: 1500,
      outputTokens: 500,
      usd: 0.1234,
      eventCount: 9,
    });
    const spec = buildSpec(view);
    expect(spec.root).toBe('root');
    expect(spec.elements.header?.props.content).toBe(
      'NIGHT COURT  |  run 0:02:05  |  case 2/2  |  cost 2.0k tok $0.12',
    );
    expect(spec.elements.status?.props).toMatchObject({
      content: 'In session - 9 events',
      tone: 'muted',
    });
    expect(spec.elements.docket?.props).toMatchObject({
      value: 'b',
      rows: [
        { value: 'a', cells: ['a', 'python:S4790', 'fixed', 'EXPLOITABLE'] },
        { value: 'b', cells: ['b', 'python:S4790', 'open', '-'] },
      ],
    });
    expect(spec.elements.caseBox?.props.title).toBe('b');
    expect(spec.elements.progress?.props).toMatchObject({
      value: 0.5,
      label: 'Progress 1/2 cases',
    });
    const rate = spec.elements.rate?.props;
    expect(rate?.values).toHaveLength(SPARKLINE_POINTS);
    expect(rate?.label).toMatch(/^Cases\/hour \d/);
  });

  it('builds an empty screen before any event', () => {
    const spec = buildSpec(initialViewState);
    expect(spec.elements.header?.props.content).toContain('case 0/0');
    expect(spec.elements.header?.props.content).toContain('cost 0 tok');
    expect(spec.elements.status?.props.content).toBe('Waiting for court events...');
    expect(spec.elements.docket?.props).not.toHaveProperty('value');
    expect(spec.elements.caseBox?.props.title).toBe('Current case');
    expect(spec.elements.progress?.props.value).toBe(0);
    expect(spec.elements.rate?.props.values).toEqual([0]);
  });

  it.each([
    ['info', 'primary'],
    ['warn', 'destructive'],
    ['done', 'success'],
  ] as const)('shows a %s banner in the %s tone', (tone, expected) => {
    const spec = buildSpec(state({ banner: { tone, text: 'notice' } }));
    expect(spec.elements.status?.props).toEqual({ content: 'notice', tone: expected, wrap: false });
  });
});
