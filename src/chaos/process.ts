/** Runs `npm run court` in its own process group, so that a kill takes every child with it. */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export interface CourtProcess {
  /** Resolves once the whole process group is gone. */
  readonly ended: Promise<{ code: number | null; signal: NodeJS.Signals | null; output: string }>;
  readonly running: () => boolean;
  /** SIGKILL for the group: no handler runs, nothing is flushed. */
  readonly kill: () => void;
}

export interface CourtCommand {
  /** The night-court checkout. */
  readonly repoDir: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

const live = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Kills every court still running; call before the harness itself exits. */
export function killAll(): void {
  for (const pid of live) signalGroup(pid, 'SIGKILL');
}

/** The environment of a court under test: nothing of the host's, so no key can reach it. */
export function courtEnv(dir: string, delayMs: number): NodeJS.ProcessEnv {
  return {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: join(dir, 'home'),
    npm_config_update_notifier: 'false',
    NIGHT_COURT_RUNS_DIR: join(dir, 'runs'),
    NIGHT_COURT_MOCK_DIR: join(dir, 'mock'),
    NIGHT_COURT_MOCK_DELAY_MS: String(delayMs),
  };
}

export function startCourt({ repoDir, args, env }: CourtCommand): CourtProcess {
  const npm = join(dirname(process.execPath), 'npm');
  const child = spawn(npm, ['run', 'court', '--', ...args], {
    cwd: repoDir,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { pid } = child;
  if (pid !== undefined) live.add(pid);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  }
  let closed = false;
  const ended: CourtProcess['ended'] = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      closed = true;
      const gone = async (): Promise<void> => {
        // A dead but unreaped court still looks alive to the pid file of the next one.
        while (pid !== undefined && signalGroup(pid, 'SIGKILL')) await pause(5);
        if (pid !== undefined) live.delete(pid);
        resolve({ code, signal, output });
      };
      void gone();
    });
  });
  return {
    ended,
    running: () => !closed,
    kill: () => {
      if (pid !== undefined) signalGroup(pid, 'SIGKILL');
    },
  };
}
