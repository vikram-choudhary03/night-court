/**
 * Keep-watch: after the docket is done, poll SonarQube until the deadline. New or reopened issues are
 * heard, and merged fixes are looked at again. One heartbeat line per poll is both the log and the
 * memory of the watch, so a crashed court carries on from events.jsonl.
 */
import { z } from 'zod';
import type { Case, CourtEvent } from '../contracts/index.js';
import { readEvents } from '../log/index.js';
import { recheckFix } from '../verifier/index.js';
import { bySeverity, storeCase } from './docket.js';
import { docketIndexOf } from './progress.js';
import { storedRunIds } from './runs.js';
import type { CourtContext } from './types.js';

export const WATCH_INTERVAL_MS = 10 * 60_000;

const PollSchema = z.object({
  poll: z.number().int().positive(),
  open: z.array(z.string()),
  rechecked: z.array(z.string()),
});
type Poll = z.infer<typeof PollSchema>;
const BaselineSchema = z.object({ openIssues: z.array(z.string()) });
const PollNumberSchema = z.object({ poll: z.number() });
const RecheckSchema = z.object({ recheck: z.enum(['ok', 'failed']) });

export interface WatchOptions {
  /** Clock time (ms) at which the court may adjourn. */
  readonly deadline: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly runDir: string;
  readonly storeRoot: string;
  /** Chosen issue keys: nothing else is heard. */
  readonly cases?: readonly string[] | undefined;
  /** Hears every unfinished case. */
  readonly hear: () => Promise<void>;
}

interface WatchState {
  /** The last successful poll; none before the first one. */
  last: Poll | undefined;
  /** Issues open at that poll, or when the docket was made; unknown for runs older than the watch. */
  open: ReadonlySet<string> | undefined;
  /** Cases whose last recheck failed. */
  readonly failing: Set<string>;
}

function restore(events: readonly CourtEvent[]): WatchState {
  let last: Poll | undefined;
  let baseline: string[] | undefined;
  const failing = new Set<string>();
  for (const event of events) {
    if (event.type === 'run.started') {
      baseline = BaselineSchema.safeParse(event.data).data?.openIssues;
    }
    if (event.type !== 'heartbeat') continue;
    last = PollSchema.safeParse(event.data).data ?? last;
    const recheck = RecheckSchema.safeParse(event.data).data?.recheck;
    if (recheck === undefined || event.caseId === undefined) continue;
    if (recheck === 'failed') failing.add(event.caseId);
    else failing.delete(event.caseId);
  }
  const open = last?.open ?? baseline;
  return { last, open: open && new Set(open), failing };
}

async function storedCases(ctx: CourtContext): Promise<Case[]> {
  const ids = await ctx.cases.listCaseIds(ctx.runId);
  const found = await Promise.all(ids.map((id) => ctx.cases.loadCase(ctx.runId, id)));
  return found.filter((c) => c !== undefined);
}

async function heardBefore(ctx: CourtContext, storeRoot: string, id: string): Promise<boolean> {
  const earlier = (await storedRunIds(storeRoot)).filter((run) => run !== ctx.runId);
  const checkpoints = await Promise.all(earlier.map((run) => ctx.checkpoints.load(run, id)));
  return checkpoints.some((cp) => cp?.nextStep === 'done');
}

/**
 * Puts an issue that (re)appeared on the docket. A reopened one becomes a new case (`-r2`, ...), so it
 * is judged afresh on its own branch. Returns the new case id, or undefined when it is already there.
 */
async function addCase(
  ctx: CourtContext,
  storeRoot: string,
  issue: Case,
  poll: number,
): Promise<string | undefined> {
  const stored = await storedCases(ctx);
  let rounds = 0;
  for (const round of stored.filter((c) => c.sonarIssueKey === issue.sonarIssueKey)) {
    const cp = await ctx.checkpoints.load(ctx.runId, round.id);
    // A crash between the two writes left no checkpoint: store that round again.
    if (cp === undefined) continue;
    // Still being heard, or added by this same poll before a crash.
    if (cp.nextStep !== 'done' || PollNumberSchema.safeParse(cp.state).data?.poll === poll) {
      return undefined;
    }
    rounds += 1;
  }
  const before = rounds + ((await heardBefore(ctx, storeRoot, issue.id)) ? 1 : 0);
  const id = before === 0 ? issue.id : `${issue.id}-r${before + 1}`;
  const indexes = await Promise.all(
    stored.map(async (c) => {
      const cp = await ctx.checkpoints.load(ctx.runId, c.id);
      return cp === undefined ? -1 : docketIndexOf(cp);
    }),
  );
  await storeCase(ctx, { ...issue, id }, { docketIndex: Math.max(-1, ...indexes) + 1, poll });
  return id;
}

/** The latest round of every issue whose fix was merged, with its PR. */
async function mergedFixes(ctx: CourtContext): Promise<{ courtCase: Case; prNumber: number }[]> {
  const latest = new Map<string, Case>();
  const stored = await storedCases(ctx);
  // A later round has the same id plus `-r<n>`, so it sorts after the earlier ones.
  stored.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  for (const c of stored) latest.set(c.sonarIssueKey, c);
  const merged: { courtCase: Case; prNumber: number }[] = [];
  for (const courtCase of latest.values()) {
    if (courtCase.status !== 'fixed') continue;
    const attempts = await ctx.cases.loadFixAttempts(ctx.runId, courtCase.id);
    const prNumber = attempts.at(-1)?.prNumber;
    if (prNumber !== undefined) merged.push({ courtCase, prNumber });
  }
  return merged;
}

/** Logs a case line only when its recheck changes between holding and failing. */
async function recheckAll(
  ctx: CourtContext,
  state: WatchState,
  open: ReadonlySet<string>,
): Promise<string[]> {
  const rechecked: string[] = [];
  for (const { courtCase, prNumber } of await mergedFixes(ctx)) {
    const { id, sonarIssueKey: key } = courtCase;
    // One poll of grace after the merge: the analysis of the main branch takes a while.
    const seen = state.last?.rechecked.includes(id) === true && state.open?.has(key) === true;
    let result;
    try {
      result = await recheckFix(
        { prNumber, stillOpen: seen && open.has(key) },
        ctx.ports.verifier.gh,
      );
    } catch {
      continue; // GitHub did not answer; the next poll asks again.
    }
    rechecked.push(id);
    if (result.ok !== state.failing.has(id)) continue;
    await ctx.journal.log({
      agent: 'verifier',
      caseId: id,
      step: 'verify',
      type: 'heartbeat',
      summary: `recheck ${result.ok ? 'passed' : 'failed'}: ${result.reason}`,
      data: { recheck: result.ok ? 'ok' : 'failed', prNumber },
    });
    if (result.ok) state.failing.delete(id);
    else state.failing.add(id);
  }
  return rechecked;
}

async function pollOnce(
  ctx: CourtContext,
  state: WatchState,
  options: WatchOptions,
): Promise<void> {
  let found: Case[];
  try {
    found = await ctx.ports.docket({ fresh: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await ctx.journal.log({
      agent: 'bailiff',
      type: 'heartbeat',
      summary: `watch: SonarQube could not be read (${reason})`,
      data: { error: reason },
    });
    return;
  }
  const poll = (state.last?.poll ?? 0) + 1;
  const open = new Set(found.map((c) => c.sonarIssueKey));
  // With nothing to compare against, the first poll only takes note of what is open.
  const before = state.open;
  const appeared = found.filter(
    (c) =>
      before !== undefined &&
      !before.has(c.sonarIssueKey) &&
      (options.cases?.includes(c.sonarIssueKey) ?? true),
  );
  const added: string[] = [];
  for (const issue of bySeverity(appeared)) {
    const id = await addCase(ctx, options.storeRoot, issue, poll);
    if (id !== undefined) added.push(id);
  }
  const rechecked = await recheckAll(ctx, state, open);
  const beat: Poll = { poll, open: [...open], rechecked };
  await ctx.journal.log({
    agent: 'bailiff',
    type: 'heartbeat',
    summary:
      `watch: ${open.size} open issue(s), ${added.length} new or reopened, ` +
      `${rechecked.length} merged fix(es) re-checked`,
    data: { ...beat, added },
  });
  state.last = beat;
  state.open = open;
  // Also picks up cases that an earlier, crashed poll stored.
  await options.hear();
}

/** Polls every {@link WATCH_INTERVAL_MS} until the deadline; the last wait is cut short to meet it. */
export async function keepWatch(ctx: CourtContext, options: WatchOptions): Promise<void> {
  const state = restore(await readEvents(options.runDir));
  for (let left = options.deadline - ctx.now().getTime(); left > 0;) {
    await options.sleep(Math.min(WATCH_INTERVAL_MS, left));
    await pollOnce(ctx, state, options);
    left = options.deadline - ctx.now().getTime();
  }
}
