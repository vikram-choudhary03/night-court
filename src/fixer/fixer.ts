import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Case, FixAttempt, FixOutcome, Ruling, CourtEvent } from '../contracts/index.js';
import { caseIdFor } from '../sonar/index.js';
import type { FixerCheckpoint } from './checkpoint.js';
import { ENV_ALLOWLIST, nodeExec, omegaExec, pickEnv, type Exec } from './exec.js';
import {
  checkoutFromOrigin,
  commitAll,
  commitAttempt,
  commitsAhead,
  ensureBranch,
  findOpenPr,
  hasAttemptCommit,
  headSha,
  isDirty,
  openPr,
  pushBranch,
  repoEnv,
  type Identity,
  type PrRef,
  type Repo,
} from './git.js';
import { branchFor, buildResumeText, buildTaskText, prBody, prTitle } from './prompt.js';
import {
  buildTirionArgs,
  classifyExit,
  parseResult,
  sessionIdFor,
  type TirionResult,
} from './tirion.js';

/** An event for the court log; the caller adds runId and timestamp (e.g. via CourtLogger.log). */
export type FixerEvent = Pick<CourtEvent, 'type' | 'summary' | 'data'> & {
  agent: 'fixer';
  step: 'fix';
  caseId: string;
};

export interface FixInput {
  case: Case;
  ruling: Ruling;
  attempt: number;
  appealEvidence?: string;
  evidence?: string;
  ruleDescription?: string;
}

export interface FixerDeps {
  /** Fork checkout the fix is made in. */
  repoDir: string;
  checkpoint: FixerCheckpoint;
  /** Court-log sink (cost, fix.pr_opened). Optional so the module runs without disk. */
  onEvent?: (event: FixerEvent) => void | Promise<void>;
  /** Environment to read FIX_MAX_REQUESTS, FIX_MODEL, FIXER_MODE and gh credentials from. */
  env?: NodeJS.ProcessEnv;
  /** Runs `git` and `gh`; default {@link nodeExec}. */
  exec?: Exec;
  /** Runs `tirion` as an Omega shell subagent; default {@link omegaExec}. */
  tirion?: Exec;
  /** `mock` fabricates a PR number and touches nothing; default from FIXER_MODE. */
  mode?: 'real' | 'mock';
  baseBranch?: string;
  /** `owner/name`; omit to use the checkout's remote. */
  ghRepo?: string;
  model?: string;
  maxRequests?: number;
  timeoutSeconds?: number;
  /** Extra attempts after exit 75 (retry-safe); default 2. */
  maxRetries?: number;
  identity?: Identity;
  /** Extra variables passed explicitly to the tirion worker (nothing else leaks from the host). */
  tirionEnv?: Record<string, string>;
}

export type FixPath = 'existing_pr' | 'opened_pr' | 'resumed' | 'new_task' | 'mock';

export interface FixResult extends FixAttempt {
  path: FixPath;
  prUrl?: string;
  /** Exit code of the last tirion run, when one ran. */
  exitCode?: number | null;
  /** True when a later `fix` call can pick up where this one stopped (killed or retries used up). */
  retryable: boolean;
  warnings: string[];
  detail?: string;
}

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const DEFAULT_IDENTITY: Identity = {
  name: 'night-court',
  email: 'night-court@users.noreply.github.com',
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Deterministic fake PR number for dry runs: 1000-9999, stable per case. */
export function mockPrNumber(caseId: string): number {
  const hex = createHash('sha256').update(`pr:${caseId}`).digest('hex').slice(0, 8);
  return 1000 + (Number.parseInt(hex, 16) % 9000);
}

/**
 * `-r2`, `-r3`, ... for a case the keep-watch reopened, so it does not reuse the branch of the fix that
 * was already merged.
 */
function roundSuffix({ id, sonarIssueKey }: Case): string {
  const base = caseIdFor(sonarIssueKey);
  const rest = id.startsWith(base) ? id.slice(base.length) : '';
  const round = rest.startsWith('-r') ? Number(rest.slice(2)) : 0;
  return Number.isInteger(round) && round > 1 ? `-r${round}` : '';
}

export async function fix(input: FixInput, deps: FixerDeps): Promise<FixResult> {
  const env = deps.env ?? process.env;
  const branch = branchFor(input.case.sonarIssueKey) + roundSuffix(input.case);
  const warnings: string[] = [];
  const base: FixResult = {
    attempt: input.attempt,
    branch,
    outcome: 'pending',
    path: 'new_task',
    retryable: false,
    warnings,
  };
  const emit = async (type: FixerEvent['type'], summary: string, data?: Record<string, unknown>) =>
    deps.onEvent?.({ agent: 'fixer', step: 'fix', caseId: input.case.id, type, summary, data });

  const mode = deps.mode ?? (env['FIXER_MODE'] === 'mock' ? 'mock' : 'real');
  if (mode === 'mock') return mockFix(input, deps, base, emit);

  const repo: Repo = {
    exec: deps.exec ?? nodeExec,
    dir: deps.repoDir,
    env: repoEnv(env),
    identity: deps.identity ?? DEFAULT_IDENTITY,
    ghRepo: deps.ghRepo,
  };
  const baseBranch = deps.baseBranch ?? 'master';
  const finish = async (
    outcome: FixOutcome,
    path: FixPath,
    extra: Partial<FixResult> = {},
  ): Promise<FixResult> => {
    const saved = await deps.checkpoint.load();
    return { ...base, outcome, path, tirionSessionId: saved.tirionSessionId, ...extra };
  };
  const reportPr = async (pr: PrRef, path: FixPath): Promise<FixResult> => {
    await deps.checkpoint.save({ prNumber: pr.number });
    await emit('fix.pr_opened', `PR #${pr.number} for ${branch}`, {
      prNumber: pr.number,
      prUrl: pr.url,
      branch,
      attempt: input.attempt,
      warnings,
    });
    return finish('pr_opened', path, { prNumber: pr.number, prUrl: pr.url });
  };

  const openIt = () =>
    openPr(repo, baseBranch, branch, prTitle(input.case), prBody(input.case, input.ruling));
  const ctx: FixContext = {
    input,
    deps,
    env,
    repo,
    baseBranch,
    branch,
    warnings,
    emit,
    finish,
    reportPr,
    openIt,
  };

  try {
    // An appeal has to add a commit, so an open PR alone does not mean the work is done.
    if (input.attempt > 1 && input.appealEvidence !== undefined) return await appealFix(ctx);

    // 1. An open PR for the branch: nothing to do.
    const existing = await findOpenPr(repo, branch);
    if (existing) return await reportPr(existing, 'existing_pr');

    // 2. Commits on the branch but no PR: open it.
    if ((await commitsAhead(repo, baseBranch, branch)) > 0) {
      return await reportPr(await openIt(), 'opened_pr');
    }

    // 3. A saved session: resume it. 4. Otherwise a new task.
    await ensureBranch(repo, baseBranch, branch);
    const { run, path, failed } = await tirionTurn(ctx);
    if (failed) return failed;

    await commitAll(repo, prTitle(input.case));
    if ((await commitsAhead(repo, baseBranch, branch)) === 0) {
      return await finish('incomplete', path, {
        exitCode: run.code,
        detail: 'tirion finished without changing any file',
      });
    }
    const pr = await reportPr(await openIt(), path);
    return { ...pr, exitCode: run.code };
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return finish('error', base.path, { detail: err.message });
  }
}

interface FixContext {
  input: FixInput;
  deps: FixerDeps;
  env: NodeJS.ProcessEnv;
  repo: Repo;
  baseBranch: string;
  branch: string;
  warnings: string[];
  emit: (
    type: FixerEvent['type'],
    summary: string,
    data?: Record<string, unknown>,
  ) => Promise<unknown>;
  finish: (outcome: FixOutcome, path: FixPath, extra?: Partial<FixResult>) => Promise<FixResult>;
  reportPr: (pr: PrRef, path: FixPath) => Promise<FixResult>;
  openIt: () => Promise<PrRef>;
}

/** Runs tirion under the attempt's saved (or new) session; `failed` is set unless it completed. */
async function tirionTurn(
  ctx: FixContext,
): Promise<{ run: TirionRun; path: FixPath; failed?: FixResult }> {
  const { input, deps, warnings, emit } = ctx;
  const saved = await deps.checkpoint.load();
  const sessionId = saved.tirionSessionId ?? sessionIdFor(input.case.id, input.attempt);
  if (saved.tirionSessionId === undefined)
    await deps.checkpoint.save({ tirionSessionId: sessionId });
  const resume = saved.tirionSessionId !== undefined;
  const path: FixPath = resume ? 'resumed' : 'new_task';

  const run = await runTirion(input, deps, ctx.env, { sessionId, resume, warnings, emit });
  if (run.cls === 'done') return { run, path };
  const killed = run.cls === 'killed' || run.cls === 'retry-safe';
  const failed = await ctx.finish(
    run.cls === 'incomplete' || killed ? 'incomplete' : 'error',
    path,
    { exitCode: run.code, retryable: killed, detail: `tirion exited ${run.code} (${run.cls})` },
  );
  return { run, path, failed };
}

/**
 * Attempt 2+: one more commit on the same branch and PR. The commit's trailer records that the
 * attempt is done, so a re-run after a crash only has to push and report.
 */
async function appealFix(ctx: FixContext): Promise<FixResult> {
  const { input, deps, repo, baseBranch, branch } = ctx;
  const attemptId = `${input.case.id}#${input.attempt}`;
  const existing = await findOpenPr(repo, branch);
  const pr = existing ? { prNumber: existing.number, prUrl: existing.url } : {};
  const publish = async (path: FixPath): Promise<FixResult> => {
    if (!existing) return ctx.reportPr(await ctx.openIt(), path);
    await pushBranch(repo, branch);
    return ctx.reportPr(existing, path);
  };

  await checkoutFromOrigin(repo, baseBranch, branch);
  if (await hasAttemptCommit(repo, baseBranch, branch, attemptId)) {
    return publish(existing ? 'existing_pr' : 'opened_pr');
  }

  const saved = await deps.checkpoint.load();
  const startHead = saved.startHead ?? (await headSha(repo));
  if (saved.startHead === undefined) await deps.checkpoint.save({ startHead });

  const { run, path, failed } = await tirionTurn(ctx);
  if (failed) return { ...failed, ...pr };

  if (!(await isDirty(repo)) && (await headSha(repo)) === startHead) {
    return ctx.finish('incomplete', path, {
      ...pr,
      exitCode: run.code,
      detail: 'tirion finished without changing any file',
    });
  }
  await commitAttempt(repo, prTitle(input.case), attemptId);
  return { ...(await publish(path)), exitCode: run.code };
}

interface TirionRun {
  cls: ReturnType<typeof classifyExit>;
  code: number | null;
}

async function runTirion(
  input: FixInput,
  deps: FixerDeps,
  env: NodeJS.ProcessEnv,
  ctx: {
    sessionId: string;
    resume: boolean;
    warnings: string[];
    emit: (
      type: FixerEvent['type'],
      summary: string,
      data?: Record<string, unknown>,
    ) => Promise<unknown>;
  },
): Promise<TirionRun> {
  const exec = deps.tirion ?? omegaExec;
  const model = deps.model ?? env['FIX_MODEL'] ?? DEFAULT_MODEL;
  const maxRequests = deps.maxRequests ?? positiveInt(env['FIX_MAX_REQUESTS'], 15);
  const timeoutSeconds = deps.timeoutSeconds ?? 900;
  const maxRetries = deps.maxRetries ?? 2;
  const childEnv = pickEnv(env, ENV_ALLOWLIST, deps.tirionEnv);
  const workDir = await mkdtemp(join(tmpdir(), 'nc-fixer-'));
  const resultFile = join(workDir, 'result.json');
  let resume = ctx.resume;
  let last: TirionRun = { cls: 'unknown', code: null };
  try {
    for (let tries = 0; tries <= maxRetries; tries++) {
      const args = buildTirionArgs({
        repoDir: deps.repoDir,
        resultFile,
        sessionId: ctx.sessionId,
        resume,
        model,
        maxModelRequests: maxRequests,
        timeoutSeconds,
      });
      const prompt = resume ? buildResumeText(input) : buildTaskText(input);
      const res = await exec('tirion', args, {
        cwd: deps.repoDir,
        env: childEnv,
        stdin: prompt,
        timeoutMs: (timeoutSeconds + 60) * 1000,
      });
      last = { cls: classifyExit(res.code, res.signal), code: res.code };
      await recordResult(resultFile, model, ctx);
      // A resume of a session that was never created: start it under the same id instead.
      if (last.cls === 'not-found' && resume) {
        resume = false;
        continue;
      }
      if (last.cls !== 'retry-safe') break;
      resume = true;
    }
    return last;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function recordResult(
  resultFile: string,
  pinnedModel: string,
  ctx: Parameters<typeof runTirion>[3],
): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(resultFile, 'utf8');
  } catch {
    return;
  }
  await rm(resultFile, { force: true });
  const result: TirionResult | undefined = parseResult(raw);
  if (result === undefined) {
    ctx.warnings.push('tirion result-json did not match the expected schema');
    return;
  }
  const effective = result.effective_model;
  if (effective && effective !== pinnedModel) {
    ctx.warnings.push(`model mismatch: pinned ${pinnedModel}, effective ${effective}`);
  }
  const turn = result.usage?.turn;
  if (turn) {
    await ctx.emit('cost', `tirion turn used ${turn.input_tokens} in / ${turn.output_tokens} out`, {
      model: effective ?? result.configured_model ?? pinnedModel,
      inputTokens: turn.input_tokens,
      outputTokens: turn.output_tokens,
    });
  }
}

async function mockFix(
  input: FixInput,
  deps: FixerDeps,
  base: FixResult,
  emit: (
    type: FixerEvent['type'],
    summary: string,
    data?: Record<string, unknown>,
  ) => Promise<unknown>,
): Promise<FixResult> {
  const saved = await deps.checkpoint.load();
  const prNumber = saved.prNumber ?? mockPrNumber(input.case.id);
  const tirionSessionId = saved.tirionSessionId ?? sessionIdFor(input.case.id, input.attempt);
  await deps.checkpoint.save({ tirionSessionId, prNumber });
  await emit('fix.pr_opened', `mock PR #${prNumber} for ${base.branch}`, {
    prNumber,
    branch: base.branch,
    attempt: input.attempt,
    mock: true,
  });
  return { ...base, outcome: 'pr_opened', path: 'mock', prNumber, tirionSessionId };
}
