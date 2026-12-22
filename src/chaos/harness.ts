/**
 * Pull the plug: start `npm run court` on the mock docket, SIGKILL it at a seeded random moment,
 * restart it, and check that the night still ends once, with nothing done twice.
 */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { mockGithubLog, readGithubLog, readLatestRun } from '../court/index.js';
import { findRunDir, readEvents } from '../log/index.js';
import { violations, type RunRecord } from './checks.js';
import { courtEnv, startCourt, type CourtProcess } from './process.js';

const POLL_MS = 5;
const RUN_TIMEOUT_MS = 120_000;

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

export function killPoint(seed: number, totalEvents: number, delayMs: number): KillPoint {
  const random = seeded(seed);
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
}

/** The log and mock GitHub of the latest run under `dir`; empty before there is one. */
export async function readRun(dir: string): Promise<RunRecord> {
  const runsRoot = join(dir, 'runs');
  const latest = await readLatestRun(runsRoot);
  const runDir = latest && (await findRunDir(runsRoot, latest.runId));
  if (!latest || !runDir) return { events: [], github: [] };
  return {
    events: await readEvents(runDir),
    github: await readGithubLog(mockGithubLog(join(dir, 'mock', latest.runId))),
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

async function runSeed(
  { repoDir, delayMs }: HarnessOptions,
  seed: number,
  baseline: RunRecord,
): Promise<SeedResult> {
  const dir = await newWorkDir();
  const point = killPoint(seed, baseline.events.length, delayMs);
  const signal = await runAndKill(repoDir, dir, delayMs, point);
  const atKill = (await readRun(dir)).events;
  const failed = await runToEnd(repoDir, dir, delayMs, ['--mock-models']);
  const problems = [...failed, ...violations(await readRun(dir), baseline)];
  if (problems.length === 0) await rm(dir, { recursive: true, force: true });
  return {
    seed,
    point,
    eventsAtKill: atKill.length,
    midRun: signal === 'SIGKILL' && !atKill.some((e) => e.type === 'run.finished'),
    problems,
    ...(problems.length === 0 ? {} : { dir }),
  };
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

/** The summary table and the verdict line. */
export function summaryTable(results: readonly SeedResult[]): string {
  const rows = [
    ['seed', 'kill after', 'events at kill', 'mid-run', 'result'],
    ...results.map((r) => [
      String(r.seed),
      `event ${r.point.afterEvents} +${r.point.extraMs}ms`,
      String(r.eventsAtKill),
      r.midRun ? 'yes' : 'no',
      r.problems.length === 0 ? 'PASS' : 'FAIL',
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
  const passed = results.filter((r) => r.problems.length === 0).length;
  const midRun = results.filter((r) => r.midRun).length;
  const verdict = `${passed}/${results.length} seeds passed; ${midRun}/${results.length} kills landed mid-run`;
  return [...table, ...details, '', verdict].join('\n');
}
