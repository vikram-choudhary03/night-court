/**
 * Claims a night with Omega's durable scheduler (`omega durable-task due-run`, cookbook recipe 41).
 * The CLI queues one paused run per epoch in a SQLite run store, inside a transaction, so only one
 * caller ever gets `queued` for a night: across restarts and across processes. The queued run is only
 * a marker. It is never dispatched, because `omega worker` drives agents, not our court workflow.
 */
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { nodeFs, writeFileAtomic } from '../store/index.js';
import { DAY_MS } from './slot.js';

const exec = promisify(execFile);
const CLI_TIMEOUT_MS = 60_000;

const AGENT_SPEC = {
  id: 'night-court',
  name: 'night-court',
  model: 'mock:none',
  instructions: 'Marker for one court night. It is queued paused and never dispatched.',
};

const DueRunOutput = z.object({
  receipt: z.object({
    counts: z.object({
      queued: z.number().int().nonnegative(),
      alreadyQueued: z.number().int().nonnegative(),
    }),
  }),
});

export type Claim = 'claimed' | 'already_claimed';

export interface ClaimPaths {
  /** The SQLite run store that remembers which nights are taken. */
  readonly runStore: string;
  /** Scratch directory for the files handed to the CLI. */
  readonly workDir: string;
}

function omegaLauncher(): string {
  const manifest = createRequire(import.meta.url).resolve('@future-agi/omega/package.json');
  return join(dirname(manifest), 'omega-launch.cjs');
}

/** The CLI gets no secrets, no user config, and no telemetry (it would leave a process behind). */
function cliEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: home,
    OMEGA_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
    OMEGA_OFFLINE: '1',
    OMEGA_NO_UPDATE_CHECK: '1',
    OMEGA_NO_AUTO_UPDATE: '1',
  };
}

async function writeJson(path: string, value: unknown): Promise<string> {
  await writeFileAtomic(nodeFs, path, `${JSON.stringify(value)}\n`);
  return path;
}

/** Takes the night that started at `slot`. Only the first caller gets `claimed`. */
export async function claimNight(slot: Date, now: Date, paths: ClaimPaths): Promise<Claim> {
  const workDir = resolve(paths.workDir);
  const runStore = resolve(paths.runStore);
  await mkdir(workDir, { recursive: true });
  await mkdir(dirname(runStore), { recursive: true });
  const spec = await writeJson(join(workDir, 'omega.agent.json'), AGENT_SPEC);
  // With lastRunAt one day before the slot, the CLI names the epoch after the slot itself, so every
  // caller on the same night asks for the same epoch, whenever it asks.
  const schedule = await writeJson(join(workDir, `schedule-${slot.getTime()}.json`), {
    scheduleId: 'nightly',
    taskId: 'night-court',
    cadence: 'daily',
    epochPrefix: 'night',
    lastRunAt: new Date(slot.getTime() - DAY_MS).toISOString(),
  });
  const args = [
    ...['durable-task', 'due-run', '--paused', '--json'],
    ...['--spec', spec, '--schedule-file', schedule],
    ...['--run-store', runStore, '--now', now.toISOString()],
  ];
  const { stdout } = await exec(process.execPath, [omegaLauncher(), ...args], {
    cwd: workDir,
    env: cliEnv(workDir),
    timeout: CLI_TIMEOUT_MS,
  });
  const { counts } = DueRunOutput.parse(JSON.parse(stdout)).receipt;
  if (counts.queued === 1) return 'claimed';
  if (counts.alreadyQueued === 1) return 'already_claimed';
  throw new Error(`omega found no due run for the night of ${slot.toISOString()}`);
}
