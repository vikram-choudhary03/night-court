import { spawn } from 'node:child_process';
import {
  CommandSubagentRunner,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
} from '@future-agi/omega-core';

export interface ExecOptions {
  cwd?: string;
  /** The child sees exactly these variables and nothing else. */
  env: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

export interface ExecResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Injectable process runner: tests pass fakes, production uses {@link nodeExec} / {@link omegaExec}. */
export type Exec = (cmd: string, args: readonly string[], opts: ExecOptions) => Promise<ExecResult>;

/** Variables a child may inherit from the host. Everything else (API keys, sandbox markers) is dropped. */
export const ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
] as const;

/** Extra variables only `gh` (never Tirion) may see. Read from the environment, never written down. */
export const GH_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_REPO'] as const;

export function pickEnv(
  source: NodeJS.ProcessEnv,
  names: readonly string[],
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

/**
 * Runs a command with an argument array and no shell. The command name is resolved through PATH on
 * purpose (`git`, `gh`): the caller controls PATH, and no argument is ever interpreted by a shell.
 */
export const nodeExec: Exec = (cmd, args, opts) =>
  new Promise((done) => {
    const child = spawn(cmd, [...args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', (err) => done({ code: 127, signal: null, stdout, stderr: err.message }));
    child.on('close', (code, signal) => done({ code, signal, stdout, stderr }));
    // A child that exits before reading its input closes the pipe; that EPIPE is not a failure.
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.stdin ?? '');
  });

/**
 * Runs the command as an Omega shell subagent: a `SubagentSupervisor` owns the session, the
 * `LocalSandbox` hides the host environment (`inheritEnv: false` lives on the sandbox, not the
 * profile) and only `opts.env` reaches the worker. A timeout maps to 143, a cancel to 130.
 */
export const omegaExec: Exec = async (cmd, args, opts) => {
  const timeoutMs = opts.timeoutMs ?? 900_000;
  const runner = new CommandSubagentRunner({ defaultTimeoutMs: timeoutMs });
  const supervisor = new SubagentSupervisor({ runner });
  try {
    const profile = createShellSubagentProfile({
      id: 'tirion-fixer',
      name: 'tirion fixer',
      command: cmd,
      args: [...args],
      timeoutMs,
      description: 'Tirion headless coding worker for one night-court fix.',
    });
    const sandbox = new LocalSandbox({
      mode: 'local',
      root: opts.cwd ?? process.cwd(),
      inheritEnv: false,
      timeoutMs,
    });
    const stdin = opts.stdin ?? '';
    const started = await supervisor.start({
      task: stdin,
      profile,
      sandbox,
      stdin,
      timeoutMs,
      env: opts.env,
    });
    const finished = await supervisor.wait(started.id);
    const result = finished.result;
    if (result === undefined) {
      return { code: 1, signal: null, stdout: '', stderr: `omega session ${finished.status}` };
    }
    let code: number = result.exitCode;
    if (result.status === 'timed_out' || result.timedOut) code = 143;
    else if (result.status === 'cancelled') code = 130;
    return { code, signal: null, stdout: result.stdout, stderr: result.stderr };
  } finally {
    supervisor.dispose();
  }
};
