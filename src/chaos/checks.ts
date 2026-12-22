/** What must be true of a court run, however often it was killed. */
import type { CourtEvent } from '../contracts/index.js';
import { eventKey, isOnceEvent, type GithubEntry, type MockCall } from '../court/index.js';

export interface RunRecord {
  readonly events: readonly CourtEvent[];
  readonly github: readonly GithubEntry[];
  readonly calls: readonly MockCall[];
}

function repeated(keys: readonly string[]): string[] {
  return [...new Set(keys.filter((key, i) => keys.indexOf(key) !== i))];
}

/**
 * Steps (`case:step:agent`) with more than one step.completed. The agent is part of the key because
 * prosecutor and defender each complete their half of `argue`.
 */
export function doubledSteps(events: readonly CourtEvent[]): string[] {
  return repeated(
    events
      .filter((e) => e.type === 'step.completed' && e.caseId !== undefined)
      .map((e) => `${e.caseId}:${e.step}:${e.agent}`),
  );
}

/** A second create or merge on the mock GitHub, and two PR numbers for one branch in the log. */
export function duplicatePrs({ events, github }: Pick<RunRecord, 'events' | 'github'>): string[] {
  const announced = events
    .filter((e) => e.type === 'fix.pr_opened')
    .map((e) => `${String(e.data?.['branch'])}#${Number(e.data?.['prNumber'])}`);
  return [
    ...repeated(github.flatMap((e) => (e.op === 'open' ? [e.branch] : []))),
    ...repeated(github.flatMap((e) => (e.op === 'merge' ? [`merge of #${e.pr}`] : []))),
    ...repeated([...new Set(announced)].map((pair) => pair.slice(0, pair.lastIndexOf('#')))),
    ...repeated(
      events.filter((e) => e.type === 'fix.pr_opened').map((e) => `event ${eventKey(e)}`),
    ),
  ];
}

export const callKey = ({ op, caseId, attempt }: MockCall): string =>
  [op, caseId ?? 'run', ...(attempt === undefined ? [] : [attempt])].join(' ');

function tally(calls: readonly MockCall[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of calls.map(callKey)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/**
 * External calls measured against an unkilled run. A call may be made once more only if it was in
 * flight at the kill, that is, not in `settled`: the court had not yet saved what came of it.
 */
export function callViolations(
  calls: readonly MockCall[],
  baseline: readonly MockCall[],
  settled: ReadonlySet<string>,
): string[] {
  const got = tally(calls);
  const want = tally(baseline);
  return [...new Set([...want.keys(), ...got.keys()])].flatMap((key) => {
    const times = got.get(key) ?? 0;
    const expected = want.get(key) ?? 0;
    if (times < expected) return [`call never made: ${key}`];
    if (expected === 0) return [`call not in an unkilled run: ${key}`];
    const allowed = settled.has(key) ? expected : expected + 1;
    return times > allowed ? [`work repeated: ${key} called ${times} times`] : [];
  });
}

const happenings = (events: readonly CourtEvent[]): string[] =>
  events
    .filter(isOnceEvent)
    .map(eventKey)
    .sort((a, b) => a.localeCompare(b));

/** Every broken promise of `run`, measured against a run nobody killed. */
export function violations(
  run: RunRecord,
  baseline: RunRecord,
  settled: ReadonlySet<string> = new Set(),
): string[] {
  const found = [
    ...doubledSteps(run.events).map((key) => `step completed twice: ${key}`),
    ...duplicatePrs(run).map((what) => `duplicate PR: ${what}`),
    ...callViolations(run.calls, baseline.calls, settled),
  ];
  const finished = run.events.filter((e) => e.type === 'run.finished').length;
  if (finished !== 1) found.push(`run.finished logged ${finished} times`);
  const got = happenings(run.events);
  const want = happenings(baseline.events);
  const missing = want.filter((key) => !got.includes(key));
  const extra = got.filter((key) => !want.includes(key));
  if (missing.length > 0) found.push(`never happened: ${missing.join(', ')}`);
  if (extra.length > 0) found.push(`not in an unkilled run: ${extra.join(', ')}`);
  return found;
}
