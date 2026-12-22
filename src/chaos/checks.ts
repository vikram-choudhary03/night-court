/** What must be true of a court run, however often it was killed. */
import type { CourtEvent } from '../contracts/index.js';
import { eventKey, isOnceEvent, type GithubEntry } from '../court/index.js';

export interface RunRecord {
  readonly events: readonly CourtEvent[];
  readonly github: readonly GithubEntry[];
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

/** Branches with two pull requests, and pull requests merged twice. */
export function duplicatePrs({ events, github }: RunRecord): string[] {
  const opened = [
    ...github.flatMap((e) => (e.op === 'open' ? [{ branch: e.branch, pr: e.pr }] : [])),
    ...events
      .filter((e) => e.type === 'fix.pr_opened')
      .map((e) => ({ branch: String(e.data?.['branch']), pr: Number(e.data?.['prNumber']) })),
  ];
  const branches = new Set(opened.map((o) => `${o.branch}#${o.pr}`));
  return [
    ...repeated([...branches].map((pair) => pair.slice(0, pair.lastIndexOf('#')))),
    ...repeated(github.flatMap((e) => (e.op === 'merge' ? [`merge of #${e.pr}`] : []))),
    ...repeated(
      events.filter((e) => e.type === 'fix.pr_opened').map((e) => `event ${eventKey(e)}`),
    ),
  ];
}

const happenings = (events: readonly CourtEvent[]): string[] =>
  events.filter(isOnceEvent).map(eventKey).sort();

/** Every broken promise of `run`, measured against a run nobody killed. */
export function violations(run: RunRecord, baseline: RunRecord): string[] {
  const found = [
    ...doubledSteps(run.events).map((key) => `step completed twice: ${key}`),
    ...duplicatePrs(run).map((what) => `duplicate PR: ${what}`),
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
