/** The night worker: wait for 22:00 IST, claim the night, start the court. */
import { setTimeout as delay } from 'node:timers/promises';
import type { Claim } from './omega.js';
import { latestSlot, withinNightWindow } from './slot.js';

const POLL_MS = 30_000;

export interface SchedulerDeps {
  readonly claim: (slot: Date, now: Date) => Promise<Claim>;
  /** Runs the court and resolves to its exit code. */
  readonly launch: () => Promise<number>;
  readonly log: (message: string) => void;
  readonly now?: () => Date;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export type TickOutcome = 'launched' | 'launch_failed' | 'already_claimed' | 'outside_window';

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const clock = (deps: SchedulerDeps): Date => (deps.now ?? (() => new Date()))();

/**
 * One look at the clock. A failed claim throws and may be tried again. Once claimed, the night is
 * spent: a court that fails or dies is resumed with `npm run court`, never started a second time.
 */
export async function tick(deps: SchedulerDeps): Promise<TickOutcome> {
  const now = clock(deps);
  const slot = latestSlot(now);
  if (!withinNightWindow(now, slot)) return 'outside_window';
  if ((await deps.claim(slot, now)) === 'already_claimed') return 'already_claimed';
  deps.log(`starting the court for the night of ${slot.toISOString()}`);
  try {
    const code = await deps.launch();
    if (code === 0) return 'launched';
    deps.log(`the court exited with code ${code}; see its log, resume with npm run court`);
  } catch (error) {
    deps.log(`the court did not finish: ${message(error)}; resume with npm run court`);
  }
  return 'launch_failed';
}

async function sleepUntilAborted(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}

/** Keeps looking until `signal` aborts. A court already running is left to finish. */
export async function runScheduler(deps: SchedulerDeps, signal: AbortSignal): Promise<void> {
  const sleep = deps.sleep ?? sleepUntilAborted;
  let settled: number | undefined;
  while (!signal.aborted) {
    const slot = latestSlot(clock(deps)).getTime();
    if (slot !== settled) {
      try {
        if ((await tick(deps)) !== 'outside_window') settled = slot;
      } catch (error) {
        deps.log(`could not claim the night, will retry: ${message(error)}`);
      }
    }
    if (!signal.aborted) await sleep(POLL_MS, signal);
  }
}
