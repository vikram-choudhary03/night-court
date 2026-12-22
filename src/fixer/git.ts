import { z } from 'zod';
import { pickEnv, GH_ENV, ENV_ALLOWLIST, type Exec } from './exec.js';

export class FixerError extends Error {
  constructor(
    message: string,
    readonly kind: 'dirty' | 'git' | 'gh' = 'git',
  ) {
    super(message);
    this.name = 'FixerError';
  }
}

export interface Identity {
  name: string;
  email: string;
}

export interface Repo {
  exec: Exec;
  dir: string;
  env: Record<string, string>;
  identity: Identity;
  /** `owner/name` for gh; omit to use the checkout's own remote. */
  ghRepo?: string;
}

export function repoEnv(source: NodeJS.ProcessEnv, extra: Record<string, string> = {}) {
  return pickEnv(source, [...ENV_ALLOWLIST, ...GH_ENV], extra);
}

export async function git(repo: Repo, ...args: string[]): Promise<string> {
  const res = await repo.exec(
    'git',
    [
      '-C',
      repo.dir,
      '-c',
      `user.name=${repo.identity.name}`,
      '-c',
      `user.email=${repo.identity.email}`,
      ...args,
    ],
    { env: repo.env },
  );
  if (res.code !== 0) throw new FixerError(`git ${args[0] ?? ''} failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

async function gitOk(repo: Repo, ...args: string[]): Promise<boolean> {
  try {
    await git(repo, ...args);
    return true;
  } catch {
    return false;
  }
}

export async function branchExists(repo: Repo, branch: string): Promise<boolean> {
  return gitOk(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
}

/** Commits on `branch` that `base` lacks; 0 when either ref is missing. */
export async function commitsAhead(repo: Repo, base: string, branch: string): Promise<number> {
  if (!(await branchExists(repo, branch))) return 0;
  try {
    const count = Number(await git(repo, 'rev-list', '--count', `${base}..${branch}`));
    return Number.isInteger(count) ? count : 0;
  } catch {
    return 0;
  }
}

export async function isDirty(repo: Repo): Promise<boolean> {
  return (await git(repo, 'status', '--porcelain')) !== '';
}

/**
 * Puts the checkout on `branch`, creating it from `base`. Never discards work: a dirty tree is only
 * accepted when it is already on `branch` (a killed run's own edits); otherwise it refuses.
 */
export async function ensureBranch(repo: Repo, base: string, branch: string): Promise<void> {
  const current = await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (current === branch) return;
  if (await isDirty(repo)) {
    throw new FixerError(
      `${repo.dir} has uncommitted changes on ${current}, unrelated to ${branch}; refusing to switch`,
      'dirty',
    );
  }
  if (await branchExists(repo, branch)) await git(repo, 'checkout', branch);
  else await git(repo, 'checkout', '-b', branch, base);
}

/** Commits any uncommitted work on the current branch; true when a commit was made. */
export async function commitAll(repo: Repo, message: string): Promise<boolean> {
  if (!(await isDirty(repo))) return false;
  await git(repo, 'add', '-A');
  await git(repo, 'commit', '-q', '-m', message);
  return true;
}

export async function headSha(repo: Repo): Promise<string> {
  return git(repo, 'rev-parse', 'HEAD');
}

/**
 * Puts the checkout on `branch` with everything origin already has, so a later plain push is a
 * fast-forward. Fails (never overwrites) when the two have diverged.
 */
export async function checkoutFromOrigin(repo: Repo, base: string, branch: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const onOrigin = (await git(repo, 'ls-remote', 'origin', ref)) !== '';
  if (onOrigin) {
    await git(repo, 'fetch', '-q', 'origin', ref);
    if (!(await branchExists(repo, branch))) await git(repo, 'branch', branch, 'FETCH_HEAD');
  }
  await ensureBranch(repo, base, branch);
  if (onOrigin) await git(repo, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
}

const ATTEMPT_TRAILER = 'Night-Court-Attempt';

/** True when a commit on `branch` (and not on `base`) carries the trailer for this attempt. */
export async function hasAttemptCommit(
  repo: Repo,
  base: string,
  branch: string,
  attemptId: string,
): Promise<boolean> {
  const format = `--format=%(trailers:key=${ATTEMPT_TRAILER},valueonly)`;
  const out = await git(repo, 'log', format, `${base}..${branch}`);
  return out.split('\n').includes(attemptId);
}

/**
 * Commits the attempt's work with its trailer. Empty when the worker committed by itself, so the
 * attempt is still marked as done.
 */
export async function commitAttempt(repo: Repo, title: string, attemptId: string): Promise<void> {
  await git(repo, 'add', '-A');
  const trailer = `${ATTEMPT_TRAILER}: ${attemptId}`;
  await git(repo, 'commit', '-q', '--allow-empty', '-m', title, '-m', trailer);
}

/** A plain (never forced) push; safe to repeat. */
export async function pushBranch(repo: Repo, branch: string): Promise<void> {
  await git(repo, 'push', '-u', 'origin', branch);
}

export interface PrRef {
  number: number;
  url: string;
}

const PrListSchema = z.array(z.object({ number: z.number().int().positive(), url: z.string() }));

async function gh(repo: Repo, args: string[], stdin?: string) {
  const repoArgs = repo.ghRepo === undefined ? [] : ['--repo', repo.ghRepo];
  const res = await repo.exec('gh', [...args, ...repoArgs], {
    cwd: repo.dir,
    env: repo.env,
    stdin,
  });
  if (res.code !== 0)
    throw new FixerError(`gh ${args[0] ?? ''} ${args[1] ?? ''} failed: ${res.stderr.trim()}`, 'gh');
  return res.stdout.trim();
}

export async function findOpenPr(repo: Repo, branch: string): Promise<PrRef | undefined> {
  const out = await gh(repo, [
    'pr',
    'list',
    '--head',
    branch,
    '--state',
    'open',
    '--json',
    'number,url',
    '--limit',
    '1',
  ]);
  const parsed = PrListSchema.safeParse(out === '' ? [] : JSON.parse(out));
  if (!parsed.success) throw new FixerError('gh pr list returned an unexpected shape', 'gh');
  return parsed.data[0];
}

/** PR number from the URL `gh pr create` prints, using string ops (no regex). */
export function prNumberFromUrl(url: string): number | undefined {
  const last = url.trim().split('/').pop();
  const n = Number(last);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Pushes the branch (safe to repeat) and opens the PR, or returns the one that raced into existence. */
export async function openPr(
  repo: Repo,
  base: string,
  branch: string,
  title: string,
  body: string,
): Promise<PrRef> {
  await pushBranch(repo, branch);
  try {
    const url =
      (
        await gh(
          repo,
          ['pr', 'create', '--base', base, '--head', branch, '--title', title, '--body-file', '-'],
          body,
        )
      )
        .split('\n')
        .pop() ?? '';
    const number = prNumberFromUrl(url);
    if (number === undefined) throw new FixerError(`gh pr create printed no PR url: ${url}`, 'gh');
    return { number, url };
  } catch (err) {
    const existing = await findOpenPr(repo, branch).catch(() => undefined);
    if (existing) return existing;
    throw err;
  }
}
