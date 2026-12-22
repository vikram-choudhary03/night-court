/**
 * Pull the plug: start `npm run court` on the mock docket, SIGKILL it at a seeded random moment,
 * restart it, and check that the night still ends once, with nothing done twice.
 */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {
  mockCallLog,
  mockGithubLog,
  mockStoreRoot,
  readCallLog,
  readGithubLog,
  readLatestRun,
} from '../court/index.js';
import { findRunDir, readEvents } from '../log/index.js';
import { violations, type RunRecord } from './checks.js';
import { courtEnv, startCourt, type CourtProcess } from './process.js';
import { settledCalls } from './settled.js';

const POLL_MS = 5;
const RUN_TIMEOUT_MS = 120_000;
/** Kill points tried for one seed before it is reported as not proven. */
const MAX_TRIES = 5;

/** mulberry32: a small seeded generator, so a seed always picks the same moment. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** When to pull the plug: `extraMs` after the log reaches `afterEvents` lines. */
export interface KillPoint {
  readonly afterEvents: number;
  readonly extraMs: number;
}

/** The kill point of a seed; `retry` picks its next one after a kill that missed. */
export function killPoint(
  seed: number,
  totalEvents: number,
  delayMs: number,
  retry = 0,
): KillPoint {
  const random = seeded(seed);
  for (let skip = 0; skip < 2 * retry; skip++) random();
  return {
    afterEvents: 1 + Math.floor(random() * Math.max(1, totalEvents - 1)),
    extraMs: Math.floor(random() * 2 * delayMs),
  };
}

export interface SeedResult {
  readonly seed: number;
  readonly point: KillPoint;
  /** Events in the log when the court died. */
  readonly eventsAtKill: number;
  /** The kill stopped a run that had not finished. */
  readonly midRun: boolean;
  /** Kill points used, including those that missed. */
  readonly tries: number;
  readonly problems: readonly string[];
  /** Kept for inspection when the seed failed. */
  readonly dir?: string | undefined;
}

export interface HarnessOptions {
  readonly repoDir: string;
  readonly seeds: readonly number[];
  /** Mock delay before and after every external call. */
  readonly delayMs: number;
  readonly onResult?: (result: SeedResult) => void;
  /** Test seam: runs on the mock directory after the restart, to plant a fault. */
  readonly afterRestart?: (mockRoot: string) => Promise<void>;
}

interface Snapshot extends RunRecord {
  readonly runId: string;
  /** Where the mocks of this run write. */
  readonly mockRoot: string;
}

/** The log and mock records of the latest run under `dir`; empty before there is one. */
export async function readRun(dir: string): Promise<Snapshot> {
  const runsRoot = join(dir, 'runs');
  const latest = await readLatestRun(runsRoot);
  const runDir = latest && (await findRunDir(runsRoot, latest.runId));
  if (!latest || !runDir) return { runId: '', mockRoot: '', events: [], github: [], calls: [] };
  const mockRoot = join(dir, 'mock', latest.runId);
  return {
    runId: latest.runId,
    mockRoot,
    events: await readEvents(runDir),
    github: await readGithubLog(mockGithubLog(mockRoot)),
    calls: await readCallLog(mockCallLog(mockRoot)),
  };
}

async function newWorkDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nc-plug-'));
  await mkdir(join(dir, 'home'));
  return dir;
}

/** Waits for the court to end by itself, killing it if it hangs. */
async function outcome(court: CourtProcess) {
  const timer = setTimeout(court.kill, RUN_TIMEOUT_MS);
  try {
    return await court.ended;
  } finally {
    clearTimeout(timer);
  }
}

async function runToEnd(
  repoDir: string,
  dir: string,
  delayMs: number,
  args: readonly string[],
): Promise<string[]> {
  const court = startCourt({ repoDir, args, env: courtEnv(dir, delayMs) });
  const { code, signal, output } = await outcome(court);
  if (code === 0) return [];
  return [`court exited ${code ?? signal}: ${output.trim().slice(-600)}`];
}

/** Starts a new night and kills it at `point`, unless it ends first. */
async function runAndKill(
  repoDir: string,
  dir: string,
  delayMs: number,
  point: KillPoint,
): Promise<NodeJS.Signals | null> {
  const court = startCourt({
    repoDir,
    args: ['--new', '--mock-models'],
    env: courtEnv(dir, delayMs),
  });
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (court.running() && Date.now() < deadline) {
    if ((await readRun(dir)).events.length >= point.afterEvents) break;
    await pause(POLL_MS);
  }
  await pause(point.extraMs);
  court.kill();
  return (await court.ended).signal;
}

/** The night as it goes when nobody pulls the plug. */
async function baselineRun(repoDir: string): Promise<RunRecord> {
  const dir = await newWorkDir();
  try {
    const failed = await runToEnd(repoDir, dir, 0, ['--new', '--mock-models']);
    const record = await readRun(dir);
    const problems = [...failed, ...violations(record, record)];
    if (problems.length > 0) throw new Error(`the unkilled run failed: ${problems.join('; ')}`);
    return record;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** One kill and restart in a fresh directory. */
async function attempt(
  { repoDir, delayMs, afterRestart }: HarnessOptions,
  point: KillPoint,
  baseline: RunRecord,
): Promise<Omit<SeedResult, 'seed' | 'tries'>> {
  const dir = await newWorkDir();
  const signal = await runAndKill(repoDir, dir, delayMs, point);
  const atKill = await readRun(dir);
  const settled = atKill.runId
    ? await settledCalls(mockStoreRoot(atKill.mockRoot), atKill.runId, atKill)
    : new Set<string>();
  const failed = await runToEnd(repoDir, dir, delayMs, ['--mock-models']);
  await afterRestart?.((await readRun(dir)).mockRoot);
  const problems = [...failed, ...violations(await readRun(dir), baseline, settled)];
  if (problems.length === 0) await rm(dir, { recursive: true, force: true });
  return {
    point,
    eventsAtKill: atKill.events.length,
    midRun: signal === 'SIGKILL' && !atKill.events.some((e) => e.type === 'run.finished'),
    problems,
    ...(problems.length === 0 ? {} : { dir }),
  };
}

/** Tries kill points until one lands mid-run or something breaks. */
async function runSeed(
  options: HarnessOptions,
  seed: number,
  baseline: RunRecord,
): Promise<SeedResult> {
  for (let tries = 1; ; tries++) {
    const point = killPoint(seed, baseline.events.length, options.delayMs, tries - 1);
    const result = await attempt(options, point, baseline);
    if (result.midRun || result.problems.length > 0 || tries === MAX_TRIES) {
      return { seed, tries, ...result };
    }
  }
}

/** Runs the seeds one after another. */
export async function pullThePlug(options: HarnessOptions): Promise<SeedResult[]> {
  const baseline = await baselineRun(options.repoDir);
  const results: SeedResult[] = [];
  for (const seed of options.seeds) {
    const result = await runSeed(options, seed, baseline);
    options.onResult?.(result);
    results.push(result);
  }
  return results;
}

/** A seed whose kills all missed proves nothing, however clean the run was. */
export function verdictOf(result: SeedResult): 'PASS' | 'FAIL' | 'NOT PROVEN' {
  if (result.problems.length > 0) return 'FAIL';
  return result.midRun ? 'PASS' : 'NOT PROVEN';
}

/** The summary table and the verdict line. */
export function summaryTable(results: readonly SeedResult[]): string {
  const rows = [
    ['seed', 'kill after', 'events at kill', 'tries', 'mid-run', 'result'],
    ...results.map((r) => [
      String(r.seed),
      `event ${r.point.afterEvents} +${r.point.extraMs}ms`,
      String(r.eventsAtKill),
      String(r.tries),
      r.midRun ? 'yes' : 'no',
      verdictOf(r),
    ]),
  ];
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0))) ?? [];
  const table = rows.map((row) =>
    row
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd(),
  );
  const details = results.flatMap((r) =>
    r.problems.map((problem) => `seed ${r.seed}: ${problem} (files: ${r.dir})`),
  );
  const passed = results.filter((r) => verdictOf(r) === 'PASS').length;
  const midRun = results.filter((r) => r.midRun).length;
  const verdict = `${passed}/${results.length} seeds passed; ${midRun}/${results.length} kills landed mid-run`;
  return [...table, ...details, '', verdict].join('\n');
}
