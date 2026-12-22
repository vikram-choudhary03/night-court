import { describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import {
  callViolations,
  doubledSteps,
  duplicatePrs,
  violations,
  type RunRecord,
} from './checks.js';

function event(type: CourtEvent['type'], extra: Partial<CourtEvent> = {}): CourtEvent {
  return {
    ts: '2026-01-01T00:00:00.000Z',
    runId: 'r',
    agent: 'fixer',
    type,
    summary: type,
    ...extra,
  };
}

const completed = event('step.completed', { caseId: 'c1', step: 'fix' });
const prEvent = (pr: number) =>
  event('fix.pr_opened', { caseId: 'c1', step: 'fix', data: { prNumber: pr, branch: 'b' } });
const clean: RunRecord = {
  events: [completed, prEvent(1), event('run.finished')],
  calls: [{ op: 'fix', caseId: 'c1', attempt: 1 }],
  github: [
    { op: 'open', pr: 1, branch: 'b', caseId: 'c1' },
    { op: 'merge', pr: 1 },
  ],
};

describe('violations', () => {
  it('finds none in an untouched run', () => {
    expect(violations(clean, clean)).toEqual([]);
  });

  it('counts completions per step and agent', () => {
    const other = { ...completed, agent: 'clerk' as const };
    expect(doubledSteps([completed, other, event('step.completed')])).toEqual([]);
    expect(doubledSteps([completed, completed, completed])).toEqual(['c1:fix:fixer']);
  });

  it('sees a second PR for a branch and a second merge', () => {
    const github: RunRecord['github'] = [
      ...clean.github,
      { op: 'open', pr: 1, branch: 'b', caseId: 'c1' },
      { op: 'merge', pr: 1 },
    ];
    expect(duplicatePrs({ events: [], github })).toEqual(['b', 'merge of #1']);
    expect(duplicatePrs({ events: [prEvent(1), prEvent(1)], github: [] })).toEqual([
      'event fix.pr_opened|c1|fix|fixer|1',
    ]);
  });

  it('lets only a call in flight at the kill happen once more', () => {
    const fix = { op: 'fix' as const, caseId: 'c1', attempt: 1 };
    const docket = { op: 'docket' as const };
    const none = new Set<string>();
    expect(callViolations([fix, fix], [fix], none)).toEqual([]);
    expect(callViolations([fix, fix], [fix], new Set(['fix c1 1']))).toEqual([
      'work repeated: fix c1 1 called 2 times',
    ]);
    expect(callViolations([fix, fix, fix], [fix], none)).toHaveLength(1);
    expect(callViolations([docket], [fix], none)).toEqual([
      'call never made: fix c1 1',
      'call not in an unkilled run: docket run',
    ]);
  });

  it('reports a run that did not finish, lost a step or invented one', () => {
    const run = { ...clean, events: [event('appeal', { caseId: 'c1' })], github: [] };
    expect(violations(run, clean)).toEqual([
      'run.finished logged 0 times',
      expect.stringContaining('never happened: fix.pr_opened'),
      expect.stringContaining('not in an unkilled run: appeal'),
    ]);
  });
});
