/**
 * The night: the Bailiff builds the docket, cases run one after another (or a few at a time), and the
 * run can be killed anywhere and resumed from the checkpoints.
 */
import { join } from 'node:path';
import { CourtLogger, findRunDir, readEvents, writeMinutes } from '../log/index.js';
import { CaseStore, CheckpointStore, StepLedger } from '../store/index.js';
import { pidFileAlive } from '../tui/liveness.js';
import { COURT_PID_FILE } from '../tui/source.js';
import type { Case } from '../contracts/index.js';
import { setStatus } from './caseSteps.js';
import { runCase } from './caseWorkflow.js';
import { Journal } from './journal.js';
import { docketIndexOf } from './progress.js';
import { reportNight, type NightSummary } from './reporter.js';
import { newRunId, readLatestRun, storedRunIds, writeLatestRun, type RunManifest } from './runs.js';
import { claimPid, releasePid } from './pid.js';
import {
  CourtKilled,
  createLock,
  type Boundary,
  type CourtContext,
  type CourtPorts,
} from './types.js';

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
    return [latest, false];
  }
  const createdAt = now();
  const manifest: RunManifest = {
    runId: newRunId(createdAt),
    mock: options.mock,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    createdAt: createdAt.toISOString(),
  };
  return [manifest, true];
}

/** Cases that no earlier run finished and no precedent already rules on. */
async function openCases(
  ctx: CourtContext,
  storeRoot: string,
  found: readonly Case[],
): Promise<Case[]> {
  const ruled = await ctx.ports.precedents.ruledCaseIds();
  const earlier = (await storedRunIds(storeRoot)).filter((id) => id !== ctx.runId);
  const open: Case[] = [];
  for (const courtCase of found) {
    // A case this run has already stored stays on its own docket.
    const own = await ctx.checkpoints.load(ctx.runId, courtCase.id);
    if (own !== undefined) {
      open.push(courtCase);
      continue;
    }
    if (ruled.has(courtCase.id)) continue;
    const done = await Promise.all(
      earlier.map((runId) => ctx.checkpoints.load(runId, courtCase.id)),
    );
    if (!done.some((cp) => cp?.nextStep === 'done')) open.push(courtCase);
  }
  return open;
}

/** Stores the docket, then announces the run. Safe to repeat until run.started is in the log. */
async function openDocket(ctx: CourtContext, storeRoot: string, limit?: number): Promise<void> {
  const open = await openCases(ctx, storeRoot, await ctx.ports.docket());
  const docket = open.slice(0, limit);
  for (const [docketIndex, courtCase] of docket.entries()) {
    if ((await ctx.checkpoints.load(ctx.runId, courtCase.id)) !== undefined) continue;
    await ctx.cases.saveCase(ctx.runId, courtCase);
    await ctx.checkpoints.save({
      runId: ctx.runId,
      caseId: courtCase.id,
      nextStep: 'intake',
      attempt: 1,
      completedSteps: [],
      state: { docketIndex },
      savedAt: ctx.now().toISOString(),
    });
  }
  await ctx.journal.log({
    agent: 'bailiff',
    type: 'run.started',
    summary: `night court is in session: ${docket.length} case(s) on the docket`,
    data: { totalCases: docket.length },
  });
}

/** Whether an earlier process of this run already gave up on the case. */
function hasFailed(ctx: CourtContext, caseId: string): boolean {
  return ctx.journal.history.some(
    (e) => e.type === 'step.completed' && e.caseId === caseId && e.data?.['error'] !== undefined,
  );
}

/** One case must not end the night: its failure is logged and the case is left for a human. */
async function hear(ctx: CourtContext, caseId: string): Promise<boolean> {
  if (hasFailed(ctx, caseId)) return false;
  try {
    await runCase(ctx, caseId);
    return true;
  } catch (error) {
    if (error instanceof CourtKilled) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    const courtCase = await ctx.cases.loadCase(ctx.runId, caseId);
    const step = (await ctx.checkpoints.load(ctx.runId, caseId))?.nextStep ?? 'intake';
    if (courtCase !== undefined) await setStatus(ctx, courtCase, 'needs_human');
    await ctx.journal.log({
      agent: 'system',
      caseId,
      step,
      type: 'step.completed',
      summary: `case failed at ${step} and is queued for a human: ${reason}`,
      data: { status: 'needs_human', error: reason },
    });
    return false;
  }
}

async function hearAll(ctx: CourtContext, concurrency: number): Promise<number> {
  const pending = (await ctx.checkpoints.listIncomplete(ctx.runId))
    .sort((a, b) => docketIndexOf(a) - docketIndexOf(b))
    .map((cp) => cp.caseId);
  let failed = 0;
  let killed: CourtKilled | undefined;
  const worker = async (): Promise<void> => {
    for (let id = pending.shift(); id !== undefined && !killed; id = pending.shift()) {
      try {
        if (!(await hear(ctx, id))) failed += 1;
      } catch (error) {
        if (!(error instanceof CourtKilled)) throw error;
        killed = error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  if (killed) throw killed;
  return failed;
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
  const logger = await CourtLogger.open({ runId, runsRoot: options.runsRoot, now });
  const journal = await Journal.open(logger);
  await claimPid(logger.runDir);
  try {
    if (isNew) await writeLatestRun(options.runsRoot, manifest);
    else {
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
      cases: new CaseStore(stores),
      checkpoints: new CheckpointStore(stores),
      ledger: new StepLedger(runId, stores),
      now,
      boundary: options.boundary,
      fixLock: createLock(),
    };
    if (!journal.history.some((e) => e.type === 'run.started')) {
      await openDocket(ctx, storeRoot, manifest.limit);
    }
    const failed = await hearAll(ctx, options.concurrency ?? 1);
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
