/**
 * The night: the Bailiff builds the docket, cases run one after another (or a few at a time), and the
 * run can be killed anywhere and resumed from the checkpoints.
 */
import { join } from 'node:path';
import { CourtLogger, findRunDir, readEvents, writeMinutes } from '../log/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { CourtEvent } from '../contracts/index.js';
import { ModelAvailability, ModelsExhaustedError } from '../models/index.js';
import { CaseStore, CheckpointStore, StepLedger } from '../store/index.js';
import { pidFileAlive } from '../tui/liveness.js';
import { COURT_PID_FILE } from '../tui/source.js';
import { setStatus } from './caseSteps.js';
import { runCase } from './caseWorkflow.js';
import { openDocket, unknownKeys } from './docket.js';
import { Journal } from './journal.js';
import { docketIndexOf } from './progress.js';
import { reportNight, type NightSummary } from './reporter.js';
import { newRunId, readLatestRun, writeLatestRun, type RunManifest } from './runs.js';
import { claimPid, releasePid } from './pid.js';
import {
  CourtKilled,
  createLock,
  type Boundary,
  type CourtContext,
  type CourtPorts,
} from './types.js';
import { keepWatch } from './watch.js';

export interface CourtPaths {
  /** Event logs: `<runsRoot>/<date>/<runId>/`. */
  readonly runsRoot: string;
  /** Checkpoints and work products of a run: `<storeRoot>/<runId>/`. */
  readonly storeRoot: string;
}

export interface NightOptions {
  readonly runsRoot: string;
  /** Start a new run instead of resuming the latest one. */
  readonly fresh: boolean;
  readonly mock: boolean;
  /** Most cases on a new docket. */
  readonly limit?: number | undefined;
  /** Sonar issue keys chosen for a new docket; only these are heard. */
  readonly cases?: readonly string[] | undefined;
  /** Keep watch until this many hours after the run first started. */
  readonly minHours?: number | undefined;
  /** Test seam for the waits of the watch. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Cases heard at once; default 1. */
  readonly concurrency?: number | undefined;
  /** The ports and store of a run, built once its manifest is known. */
  readonly open: (manifest: RunManifest) => Promise<{ ports: CourtPorts; storeRoot: string }>;
  readonly now?: () => Date;
  readonly boundary?: Boundary;
}

export type NightResult =
  | ({ readonly status: 'finished' } & NightSummary)
  /** The latest run already has its run.finished; nothing was done. */
  | { readonly status: 'already_finished'; readonly runId: string };

export class CourtBusyError extends Error {
  constructor(runId: string) {
    super(`another court process is still running ${runId}`);
    this.name = 'CourtBusyError';
  }
}

async function pickRun(options: NightOptions, now: () => Date): Promise<[RunManifest, boolean]> {
  const latest = await readLatestRun(options.runsRoot);
  if (latest !== undefined && !options.fresh) {
    if (options.mock && !latest.mock) {
      throw new Error(
        `the latest run ${latest.runId} is real; it cannot be resumed with mock models`,
      );
    }
    // The run keeps its original start; only the length of the watch may be changed.
    const { minHours } = options;
    return [minHours === undefined ? latest : { ...latest, minHours }, false];
  }
  const createdAt = now();
  const manifest: RunManifest = {
    runId: newRunId(createdAt),
    mock: options.mock,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.cases === undefined ? {} : { cases: [...options.cases] }),
    ...(options.minHours === undefined ? {} : { minHours: options.minHours }),
    createdAt: createdAt.toISOString(),
  };
  return [manifest, true];
}

/** A case the court gave up on, for now or for good. */
interface Failure {
  /** Set when only the models' quota stopped it: worth another hearing from then on. */
  readonly retryAt?: number | undefined;
  /** How often it failed in this run. */
  readonly count: number;
}

/** How an earlier process of this run left the case, if it failed. */
function failureIn(history: readonly CourtEvent[], caseId: string): Failure | undefined {
  const failed = history.filter(
    (e) => e.type === 'step.completed' && e.caseId === caseId && e.data?.['error'] !== undefined,
  );
  const last = failed.at(-1);
  if (last === undefined) return undefined;
  const retryAt = Date.parse(String(last.data?.['retryAt']));
  return { count: failed.length, ...(Number.isNaN(retryAt) ? {} : { retryAt }) };
}

function mayHear(ctx: CourtContext, failure: Failure | undefined): boolean {
  return (
    failure === undefined ||
    (failure.retryAt !== undefined && failure.retryAt <= ctx.now().getTime())
  );
}

/** Spent quotas outlive a crash: the log says until when. */
function restoreModels(models: ModelAvailability, history: readonly CourtEvent[]): void {
  for (const event of history) {
    if (event.type !== 'model.fallback') continue;
    const until = Date.parse(String(event.data?.['until']));
    if (!Number.isNaN(until)) models.exhaust(String(event.data?.['from']), until);
  }
}

/** One case must not end the night: its failure is logged and the case is left for a human. */
async function hear(
  ctx: CourtContext,
  caseId: string,
  previous: Failure | undefined,
): Promise<Failure | undefined> {
  const before = previous ?? failureIn(ctx.journal.history, caseId);
  if (!mayHear(ctx, before)) return before;
  try {
    await runCase(ctx, caseId);
    return undefined;
  } catch (error) {
    if (error instanceof CourtKilled) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    const courtCase = await ctx.cases.loadCase(ctx.runId, caseId);
    const step = (await ctx.checkpoints.load(ctx.runId, caseId))?.nextStep ?? 'intake';
    if (courtCase !== undefined) await setStatus(ctx, courtCase, 'needs_human');
    const retryAt = error instanceof ModelsExhaustedError ? error.retryAt : undefined;
    const count = (before?.count ?? 0) + 1;
    await ctx.journal.log({
      agent: 'system',
      caseId,
      step,
      type: 'step.completed',
      summary: `case failed at ${step} and is queued for a human: ${reason}`,
      data: {
        status: 'needs_human',
        error: reason,
        // Keeps a second failure of the same step from being dropped as a repeat.
        attempt: count,
        ...(retryAt === undefined ? {} : { retryAt: new Date(retryAt).toISOString() }),
      },
    });
    return { count, ...(retryAt === undefined ? {} : { retryAt }) };
  }
}

async function hearAll(
  ctx: CourtContext,
  concurrency: number,
  failed: Map<string, Failure>,
): Promise<void> {
  const pending = (await ctx.checkpoints.listIncomplete(ctx.runId))
    .sort((a, b) => docketIndexOf(a) - docketIndexOf(b))
    .map((cp) => cp.caseId)
    // A failed case stays unfinished; the watch runs it again only once its models are back.
    .filter((id) => mayHear(ctx, failed.get(id)));
  let killed: CourtKilled | undefined;
  const worker = async (): Promise<void> => {
    for (let id = pending.shift(); id !== undefined && !killed; id = pending.shift()) {
      try {
        const failure = await hear(ctx, id, failed.get(id));
        if (failure === undefined) failed.delete(id);
        else failed.set(id, failure);
      } catch (error) {
        if (!(error instanceof CourtKilled)) throw error;
        killed = error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  if (killed) throw killed;
}

export async function hasFinished(runDir: string): Promise<boolean> {
  return (await readEvents(runDir)).some((e) => e.type === 'run.finished');
}

/** Starts a new night or resumes the latest one. */
export async function runNight(options: NightOptions): Promise<NightResult> {
  const now = options.now ?? (() => new Date());
  const latest = await readLatestRun(options.runsRoot);
  const latestDir = latest && (await findRunDir(options.runsRoot, latest.runId));
  if (latest && latestDir && (await pidFileAlive(join(latestDir, COURT_PID_FILE)))) {
    throw new CourtBusyError(latest.runId);
  }
  // A dry run would take over the latest-run pointer and orphan an interrupted real run.
  if (options.fresh && options.mock && latest && !latest.mock) {
    if (!(latestDir && (await hasFinished(latestDir)))) {
      throw new Error(
        `the real run ${latest.runId} is unfinished; resume it before starting a mock run`,
      );
    }
  }
  const [manifest, isNew] = await pickRun(options, now);
  const { runId } = manifest;
  if (!isNew && latestDir && (await hasFinished(latestDir))) {
    return { status: 'already_finished', runId };
  }
  // Built first: a run whose configuration is incomplete must leave no trace.
  const { ports, storeRoot } = await options.open(manifest);
  if (isNew && manifest.cases !== undefined) {
    // Checked before anything is written: a mistyped key must leave no unfinished run behind.
    const unknown = unknownKeys(await ports.docket(), manifest.cases);
    if (unknown.length > 0) {
      throw new Error(`not an open security issue: ${unknown.join(', ')}`);
    }
  }
  const logger = await CourtLogger.open({ runId, runsRoot: options.runsRoot, now });
  const journal = await Journal.open(logger);
  await claimPid(logger.runDir);
  try {
    if (isNew || options.minHours !== undefined) {
      await writeLatestRun(options.runsRoot, manifest);
    }
    if (!isNew) {
      await journal.log({
        agent: 'system',
        type: 'run.crashed_detected',
        summary: `run ${runId} stopped before it finished; resuming`,
      });
    }
    const stores = { rootDir: storeRoot, now };
    const ctx: CourtContext = {
      runId,
      ports,
      journal,
      models: new ModelAvailability(() => now().getTime()),
      cases: new CaseStore(stores),
      checkpoints: new CheckpointStore(stores),
      ledger: new StepLedger(runId, stores),
      now,
      boundary: options.boundary,
      fixLock: createLock(),
    };
    if (!journal.history.some((e) => e.type === 'run.started')) {
      await openDocket(ctx, storeRoot, manifest);
    }
    restoreModels(ctx.models, journal.history);
    const failures = new Map<string, Failure>();
    const hearOpen = () => hearAll(ctx, options.concurrency ?? 1, failures);
    await hearOpen();
    if (manifest.minHours !== undefined) {
      await keepWatch(ctx, {
        deadline: Date.parse(manifest.createdAt) + manifest.minHours * 3_600_000,
        sleep: options.sleep ?? ((ms) => delay(ms)),
        runDir: logger.runDir,
        storeRoot,
        cases: manifest.cases,
        hear: hearOpen,
      });
    }
    const failed = failures.size;
    const all = await ctx.cases.listCaseIds(runId);
    const summary: NightSummary = {
      runId,
      totalCases: all.length,
      done: all.length - failed,
      failed,
    };
    await journal.log({
      agent: 'bailiff',
      type: 'run.finished',
      summary: `court adjourned: ${summary.done} case(s) heard, ${failed} failed`,
      data: { ...summary },
    });
    await reportNight(journal, summary);
    await writeMinutes(logger.runDir);
    return { status: 'finished', ...summary };
  } finally {
    await releasePid(logger.runDir);
  }
}
