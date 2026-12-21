/**
 * P3 spike: run Tirion headless as an unattended worker against a local checkout.
 *
 * Usage:
 *   TARGET_REPO_DIR=/path/to/streamlink npx tsx spikes/tirion/run-fix.ts [--kill-after=<seconds>]
 *
 * Without --kill-after it does one full run. With it, the first run is killed (SIGTERM) after the
 * given number of seconds and then resumed with `tirion --resume <session_id> --prompt -`.
 * Output (result-json, stdout, stderr) goes to .omega/spike-tirion/<stamp>/ (git-ignored), or to
 * $SPIKE_OUT_DIR/<stamp>/ when that is set.
 * Nothing here reads, prints or writes a key or token: the child gets an allowlisted environment.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

export const SPIKE_BRANCH = 'nightcourt/spike-test';

/** A small, harmless task: document real, currently undocumented functions in one file. */
export function fixPrompt(file: string, functions: readonly string[]): string {
  const names = functions.map((f) => `\`${f}\``).join(' and ');
  return [
    `In ${file}, add a short Google-style docstring to ${names},`,
    'describing the parameters and the return value.',
    'Change nothing else: no other files, no behaviour changes, no formatting changes elsewhere.',
    'Do not run the test suite, do not commit, and do not push.',
  ].join(' ');
}

/** The full run and the kill+resume run edit different files so neither has to undo the other. */
export const FULL_RUN_PROMPT = fixPrompt('src/streamlink/utils/random.py', ['random_token']);
export const KILL_RUN_PROMPT = fixPrompt('src/streamlink/utils/crypto.py', [
  'pad_pkcs5',
  'unpad_pkcs5',
]);

export const RESUME_PROMPT =
  'You were interrupted. Continue the task from where you stopped and finish it; if it is ' +
  'already done, verify the change and say so. Do not commit and do not push.';

/** Exit classes for a headless Tirion run (see `tirion --help`, "Exit codes"). */
export type ExitClass =
  'done' | 'incomplete' | 'usage-error' | 'not-found' | 'retry-safe' | 'killed' | 'unknown';

export function classifyExit(code: number | null, signal: NodeJS.Signals | null = null): ExitClass {
  if (code === null) return signal ? 'killed' : 'unknown';
  switch (code) {
    case 0:
      return 'done';
    case 1:
      return 'incomplete';
    case 2:
      return 'usage-error';
    case 3:
      return 'not-found';
    case 75:
      return 'retry-safe';
    case 130:
    case 143:
      return 'killed';
    default:
      return 'unknown';
  }
}

/** Whether the Fixer may simply run the same command (or resume) again. */
export function isRetryable(cls: ExitClass): boolean {
  return cls === 'retry-safe' || cls === 'killed';
}

/** Token totals as Tirion 0.5.0.983 writes them under `usage.session` and `usage.turn`. */
const TokenTotalsSchema = z
  .object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    reasoning_output_tokens: z.number().optional(),
    cached_input_tokens: z.number().optional(),
    cache_write_input_tokens: z.number().optional(),
    estimated_usd_micros: z.number().optional(),
    subscription_covered_usd_micros: z.number().optional(),
    provider_request_attempts: z.number().optional(),
  })
  .loose();

/**
 * The parts of Tirion's `result-json` aggregate (schema_version 1) this spike relies on.
 * Shape taken from a real run; unknown keys (pricing detail, per-request records) pass through.
 */
export const TirionResultSchema = z
  .object({
    schema_version: z.number(),
    session_id: z.string().min(1),
    outcome: z.object({ status: z.string().min(1) }).loose(),
    exit_code: z.number().nullish(),
    exit_classification: z.string().nullish(),
    // A cancelled run omits stop_reason, effective_model, turn_ids and final_text.
    stop_reason: z.string().nullish(),
    configured_model: z.string().nullish(),
    effective_model: z.string().nullish(),
    model_steps: z.number().nullish(),
    tools: z
      .object({ calls: z.number(), successes: z.number(), errors: z.number(), denials: z.number() })
      .loose()
      .optional(),
    permissions: z
      .object({ mode: z.string(), auto_approved: z.number(), denied: z.number() })
      .loose()
      .optional(),
    usage: z
      .object({ session: TokenTotalsSchema.optional(), turn: TokenTotalsSchema.optional() })
      .loose()
      .optional(),
  })
  .loose();
export type TirionResult = z.infer<typeof TirionResultSchema>;

export function parseResult(raw: string): TirionResult {
  return TirionResultSchema.parse(JSON.parse(raw));
}

export interface TirionRunOptions {
  repoDir: string;
  resultFile: string;
  resumeSessionId?: string;
  maxModelRequests?: number;
  timeoutSeconds?: number;
  allowNetwork?: string;
}

export function buildTirionArgs(opts: TirionRunOptions): string[] {
  const args: string[] = [];
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
  args.push(
    '--prompt',
    '-',
    '--cd',
    opts.repoDir,
    '--mode',
    'build',
    '--format',
    'result-json',
    '--result-file',
    opts.resultFile,
    '--max-model-requests',
    String(opts.maxModelRequests ?? 15),
    '--timeout',
    String(opts.timeoutSeconds ?? 900),
    '--prompt-permission-mode',
    'allow-and-record',
    `--allow-network=${opts.allowNetwork ?? 'github.com'}`,
  );
  return args;
}

/** Variables the child may see. Everything else (API keys, tokens, sandbox markers) is dropped. */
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

export function buildChildEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** One-line summary of a parsed result: exit class, models, tools, permissions, session tokens. */
export function summarizeResult(r: TirionResult): string {
  const u = r.usage?.session;
  const tokens = u
    ? `tokens in=${u.input_tokens} (cached ${u.cached_input_tokens ?? 0}) out=${u.output_tokens}` +
      ` est_usd=${((u.estimated_usd_micros ?? 0) / 1e6).toFixed(4)}`
    : 'tokens n/a';
  const tools = r.tools ? `tools=${r.tools.calls} (denied ${r.tools.denials})` : 'tools n/a';
  const perms = r.permissions
    ? `permissions auto_approved=${r.permissions.auto_approved} denied=${r.permissions.denied}`
    : 'permissions n/a';
  return [
    `exit_classification=${r.exit_classification ?? '?'}`,
    `model=${r.configured_model ?? '?'}->${r.effective_model ?? '?'}`,
    tools,
    perms,
    tokens,
  ].join(' ');
}

/** First `sess_…` id in a text stream, for when the run is killed before writing its result. */
export function findSessionId(text: string): string | undefined {
  return /\bsess_[0-9a-f]{4,}\b/.exec(text)?.[0];
}

export function parseKillAfter(argv: readonly string[]): number | undefined {
  for (const arg of argv) {
    const match = /^--kill-after=(\d+(?:\.\d+)?)$/.exec(arg);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

interface ProcResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function run(
  cmd: string,
  args: readonly string[],
  opts: {
    cwd?: string;
    env: Record<string, string>;
    stdin?: string;
    killAfterMs?: number;
    echo?: boolean;
  },
): Promise<ProcResult> {
  return new Promise((done, fail) => {
    const started = performance.now();
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (opts.echo) process.stderr.write(text.replace(/^(?=.)/gm, '  [tirion] '));
    });
    let timer: NodeJS.Timeout | undefined;
    if (opts.killAfterMs !== undefined) {
      timer = setTimeout(() => {
        console.log(`-- killing tirion (SIGTERM) after ${opts.killAfterMs} ms`);
        child.kill('SIGTERM');
      }, opts.killAfterMs);
    }
    child.on('error', fail);
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      done({ code, signal, stdout, stderr, ms: Math.round(performance.now() - started) });
    });
    // A child that exits before reading its input (git) closes the pipe; that EPIPE is not a failure.
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') fail(err);
    });
    child.stdin.end(opts.stdin ?? '');
  });
}

async function git(
  repoDir: string,
  env: Record<string, string>,
  ...args: string[]
): Promise<string> {
  const res = await run('git', ['-C', repoDir, ...args], { env });
  if (res.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

/** Idempotent: re-running after a crash reuses the branch instead of failing. */
async function ensureSpikeBranch(repoDir: string, env: Record<string, string>): Promise<void> {
  const current = await git(repoDir, env, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (current === SPIKE_BRANCH) return;
  const dirty = await git(repoDir, env, 'status', '--porcelain');
  if (dirty)
    throw new Error(`${repoDir} has uncommitted changes on ${current}; refusing to switch`);
  const exists = await git(repoDir, env, 'branch', '--list', SPIKE_BRANCH);
  await git(
    repoDir,
    env,
    ...(exists ? ['checkout', SPIKE_BRANCH] : ['checkout', '-b', SPIKE_BRANCH]),
  );
}

async function runTirion(
  label: string,
  opts: TirionRunOptions,
  prompt: string,
  outDir: string,
  env: Record<string, string>,
  killAfterMs?: number,
): Promise<{ cls: ExitClass; result?: TirionResult; sessionId?: string }> {
  const args = buildTirionArgs(opts);
  console.log(`\n== ${label}: tirion ${args.join(' ')}`);
  const res = await run('tirion', args, { env, stdin: prompt, killAfterMs, echo: true });
  await writeFile(resolve(outDir, `${label}.stdout.txt`), res.stdout);
  await writeFile(resolve(outDir, `${label}.stderr.txt`), res.stderr);
  const cls = classifyExit(res.code, res.signal);
  console.log(`-- ${label}: exit=${res.code} signal=${res.signal} class=${cls} wall=${res.ms} ms`);
  const permissions = res.stderr.split('\n').filter((l) => /permission|denied|blocked/i.test(l));
  console.log(`-- ${label}: permission/denial lines: ${permissions.length}`);
  for (const line of permissions) console.log(`   ${line}`);

  let result: TirionResult | undefined;
  try {
    const raw = await readFile(opts.resultFile, 'utf8');
    const parsed = TirionResultSchema.safeParse(JSON.parse(raw));
    if (parsed.success) result = parsed.data;
    else console.log(`-- ${label}: result-json did not match schema: ${parsed.error.message}`);
  } catch (err) {
    console.log(`-- ${label}: no readable result file (${(err as Error).message})`);
  }
  if (result) {
    console.log(
      `-- ${label}: session_id=${result.session_id} outcome.status=${result.outcome.status}`,
    );
    console.log(`-- ${label}: ${summarizeResult(result)}`);
  }
  const sessionId = result?.session_id ?? findSessionId(res.stderr) ?? findSessionId(res.stdout);
  return { cls, result, sessionId };
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const repoDir = env['TARGET_REPO_DIR'];
  if (!repoDir) {
    console.error('TARGET_REPO_DIR is required');
    return 2;
  }
  const killAfter = parseKillAfter(argv);
  const childEnv = buildChildEnv(env);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = resolve(env['SPIKE_OUT_DIR'] ?? resolve('.omega', 'spike-tirion'), stamp);
  await mkdir(outDir, { recursive: true });
  console.log(`output dir: ${outDir}`);

  await ensureSpikeBranch(repoDir, childEnv);
  const first = await runTirion(
    killAfter === undefined ? 'full' : 'killed',
    { repoDir, resultFile: resolve(outDir, 'first.json') },
    killAfter === undefined ? FULL_RUN_PROMPT : KILL_RUN_PROMPT,
    outDir,
    childEnv,
    killAfter === undefined ? undefined : killAfter * 1000,
  );

  let final = first;
  if (killAfter !== undefined) {
    if (!first.sessionId) {
      console.error('killed run left no session id; cannot resume');
      return 1;
    }
    final = await runTirion(
      'resumed',
      { repoDir, resultFile: resolve(outDir, 'resumed.json'), resumeSessionId: first.sessionId },
      RESUME_PROMPT,
      outDir,
      childEnv,
    );
    console.log(`-- resumed same session: ${final.sessionId === first.sessionId}`);
  }

  const diff = await git(repoDir, childEnv, 'diff', '--stat');
  console.log(`\n== diff in ${repoDir}:\n${diff || '(none)'}`);
  return final.cls === 'done' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => (process.exitCode = code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
