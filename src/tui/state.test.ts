import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCourtEventLine, type CourtEvent } from '../contracts/index.js';
import { FIXTURE_EVENTS_PATH } from './source.js';
import {
  TRANSCRIPT_LIMIT,
  initialViewState,
  isAdjourned,
  markAdjourned,
  reduceCourtEvent,
  type ViewState,
} from './state.js';

const RUN = 'run-test';
let clock = Date.parse('2026-12-21T22:00:00Z');

function ev(
  partial: Omit<CourtEvent, 'ts' | 'runId' | 'summary'> & { summary?: string },
): CourtEvent {
  clock += 1000;
  return { ts: new Date(clock).toISOString(), runId: RUN, summary: '', ...partial };
}

function fold(events: readonly CourtEvent[], from: ViewState = initialViewState): ViewState {
  return events.reduce(reduceCourtEvent, from);
}

function fixtureEvents(): CourtEvent[] {
  return readFileSync(FIXTURE_EVENTS_PATH, 'utf8')
    .split('\n')
    .map(parseCourtEventLine)
    .filter((event): event is CourtEvent => event !== undefined);
}

const opened = (caseId: string, rule = 'python:S4790'): CourtEvent =>
  ev({ caseId, step: 'intake', agent: 'bailiff', type: 'case.opened', data: { rule } });

describe('reduceCourtEvent', () => {
  it('starts a run with its id, start time and announced case total', () => {
    const start = ev({ agent: 'system', type: 'run.started', data: { totalCases: 3 } });
    const state = fold([start]);
    expect(state.runId).toBe(RUN);
    expect(state.startedAt).toBe(Date.parse(start.ts));
    expect(state.lastEventAt).toBe(Date.parse(start.ts));
    expect(state.totalCases).toBe(3);
    expect(state.eventCount).toBe(1);
  });

  it('ignores a run.started total that is not a count', () => {
    const state = fold([ev({ agent: 'system', type: 'run.started', data: { totalCases: 'x' } })]);
    expect(state.totalCases).toBeUndefined();
  });

  it('opens cases in order with their rule and makes the latest one current', () => {
    const state = fold([opened('c1'), opened('c2', 'python:S2245')]);
    expect(state.docket.map((entry) => [entry.caseId, entry.rule, entry.status])).toEqual([
      ['c1', 'python:S4790', 'open'],
      ['c2', 'python:S2245', 'open'],
    ]);
    expect(state.currentCaseId).toBe('c2');
  });

  it('adds a case it first sees mid-way with an unknown rule', () => {
    const state = fold([
      ev({ caseId: 'c9', step: 'argue', agent: 'prosecutor', type: 'step.started' }),
    ]);
    expect(state.docket[0]).toMatchObject({
      caseId: 'c9',
      rule: '?',
      status: 'in_progress',
      step: 'argue',
    });
  });

  it('keeps the rule when case.opened has no rule', () => {
    const state = fold([opened('c1'), ev({ caseId: 'c1', agent: 'bailiff', type: 'case.opened' })]);
    expect(state.docket[0]?.rule).toBe('python:S4790');
  });

  it('records prosecutor, defender and judge text in the transcript', () => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'investigator', type: 'step.completed', summary: 'case file' }),
      ev({ caseId: 'c1', agent: 'prosecutor', type: 'step.started', summary: 'Arguing' }),
      ev({ caseId: 'c1', agent: 'prosecutor', type: 'handoff', summary: 'Guilty.' }),
      ev({ caseId: 'c1', agent: 'defender', type: 'handoff', summary: 'Innocent.' }),
      ev({ caseId: 'c1', agent: 'defender', type: 'handoff', summary: '   ' }),
      ev({
        caseId: 'c1',
        agent: 'judge',
        type: 'cost',
        summary: 'call',
        data: { model: 'm', inputTokens: 1, outputTokens: 1 },
      }),
      ev({
        caseId: 'c1',
        agent: 'judge',
        type: 'ruling',
        summary: 'Exploitable.',
        data: { verdict: 'EXPLOITABLE', confidence: 0.8 },
      }),
    ]);
    expect(state.docket[0]?.transcript).toEqual([
      { agent: 'prosecutor', text: 'Guilty.' },
      { agent: 'defender', text: 'Innocent.' },
      { agent: 'judge', text: 'Exploitable.' },
    ]);
  });

  it(`keeps only the last ${TRANSCRIPT_LIMIT} transcript lines`, () => {
    const lines = Array.from({ length: TRANSCRIPT_LIMIT + 3 }, (_, index) =>
      ev({ caseId: 'c1', agent: 'prosecutor', type: 'handoff', summary: `line ${index}` }),
    );
    const transcript = fold([opened('c1'), ...lines]).docket[0]?.transcript ?? [];
    expect(transcript).toHaveLength(TRANSCRIPT_LIMIT);
    expect(transcript.at(-1)?.text).toBe(`line ${TRANSCRIPT_LIMIT + 2}`);
  });

  it.each([
    ['EXPLOITABLE', 'in_progress'],
    ['SAFE', 'needs_human'],
    ['UNSURE', 'needs_human'],
  ] as const)('maps a %s ruling to %s', (verdict, status) => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'judge', type: 'ruling', data: { verdict, confidence: 0.7 } }),
    ]);
    expect(state.docket[0]).toMatchObject({ verdict, status, confidence: 0.7 });
  });

  it('ignores a ruling without a valid verdict', () => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'judge', type: 'ruling', data: { verdict: 'MAYBE' } }),
    ]);
    expect(state.docket[0]?.verdict).toBeUndefined();
    expect(state.docket[0]?.status).toBe('open');
  });

  it('follows a fix through a failed verify, an appeal and a pass', () => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'judge', type: 'ruling', data: { verdict: 'EXPLOITABLE' } }),
      ev({
        caseId: 'c1',
        step: 'fix',
        agent: 'fixer',
        type: 'fix.pr_opened',
        data: { prNumber: 41 },
      }),
      ev({ caseId: 'c1', step: 'verify', agent: 'verifier', type: 'verify.failed' }),
      ev({ caseId: 'c1', agent: 'judge', type: 'appeal' }),
      ev({ caseId: 'c1', agent: 'fixer', type: 'fix.pr_opened', data: { prNumber: 42 } }),
      ev({ caseId: 'c1', agent: 'verifier', type: 'verify.passed' }),
    ]);
    expect(state.docket[0]).toMatchObject({
      status: 'fixed',
      prNumber: 42,
      appeals: 1,
      step: 'verify',
    });
    expect(state.closedAt).toHaveLength(1);
  });

  it('marks a hung jury as final and does not reopen it on later steps', () => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'judge', type: 'hung_jury' }),
      ev({ caseId: 'c1', agent: 'clerk', type: 'step.started' }),
    ]);
    expect(state.docket[0]?.status).toBe('hung_jury');
    expect(state.closedAt).toHaveLength(1);
  });

  it('takes an explicit status from other case events', () => {
    const state = fold([
      opened('c1'),
      ev({ caseId: 'c1', agent: 'clerk', type: 'step.completed', data: { status: 'closed' } }),
      ev({ caseId: 'c1', agent: 'clerk', type: 'step.completed', data: { status: 'bogus' } }),
    ]);
    expect(state.docket[0]?.status).toBe('closed');
  });

  it('adds up tokens and dollars from cost events', () => {
    const state = fold([
      ev({
        agent: 'judge',
        type: 'cost',
        data: { model: 'm', inputTokens: 100, outputTokens: 20 },
      }),
      ev({
        agent: 'judge',
        type: 'cost',
        data: { model: 'm', inputTokens: 50, outputTokens: 5, usd: 0.25 },
      }),
      ev({
        agent: 'judge',
        type: 'cost',
        data: { model: 'm', inputTokens: 50, outputTokens: 5, usd: 0.5 },
      }),
    ]);
    expect(state).toMatchObject({ inputTokens: 200, outputTokens: 30, usd: 0.75 });
  });

  it('leaves dollars unknown when no cost event carries them', () => {
    const state = fold([
      ev({ agent: 'judge', type: 'cost', data: { model: 'm', inputTokens: 1, outputTokens: 2 } }),
    ]);
    expect(state.usd).toBeUndefined();
  });

  it('shows a crash, then where the run resumed by case number and step', () => {
    const crashed = fold([
      opened('c1'),
      opened('c2'),
      ev({
        caseId: 'c2',
        step: 'argue',
        agent: 'system',
        type: 'run.crashed_detected',
        summary: 'process exited',
      }),
    ]);
    expect(crashed.banner).toEqual({ tone: 'warn', text: 'Crash detected: process exited' });
    const resumed = fold(
      [ev({ caseId: 'c2', step: 'argue', agent: 'system', type: 'step.resumed' })],
      crashed,
    );
    expect(resumed.banner).toEqual({ tone: 'info', text: 'Resumed at case #2, step argue' });
  });

  it('names a resume without a case or step plainly', () => {
    const state = fold([ev({ agent: 'system', type: 'step.resumed' })]);
    expect(state.banner?.text).toBe('Resumed at unknown case, step unknown');
  });

  it('finishes the run with its summary', () => {
    const state = fold([ev({ agent: 'reporter', type: 'run.finished', summary: 'All done' })]);
    expect(state.finished).toBe(true);
    expect(state.banner).toEqual({ tone: 'done', text: 'All done' });
  });

  it('replays the whole fixture into a finished run', () => {
    const state = fold(fixtureEvents());
    expect(state.finished).toBe(true);
    expect(state.totalCases).toBe(5);
    expect(state.docket.map((entry) => entry.status)).toEqual([
      'needs_human',
      'fixed',
      'fixed',
      'hung_jury',
      'needs_human',
    ]);
    expect(state.closedAt).toHaveLength(5);
    expect(state.usd).toBeCloseTo(1.36, 2);
  });
});

describe('adjournment', () => {
  it('marks a running court adjourned and clears it when events come back', () => {
    const running = fold([opened('c1')]);
    const adjourned = markAdjourned(running);
    expect(isAdjourned(adjourned)).toBe(true);
    expect(adjourned.banner?.text).toBe('Court adjourned (process stopped)');
    const back = fold([ev({ caseId: 'c1', agent: 'prosecutor', type: 'handoff' })], adjourned);
    expect(isAdjourned(back)).toBe(false);
    expect(back.banner).toBeUndefined();
  });

  it('does not adjourn a finished run', () => {
    const finished = fold([ev({ agent: 'reporter', type: 'run.finished', summary: 'done' })]);
    expect(markAdjourned(finished)).toBe(finished);
    expect(isAdjourned(finished)).toBe(false);
  });
});
