import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeExec, type Exec } from './exec.js';
import { fix, type FixResult } from './fixer.js';
import { sessionIdFor } from './tirion.js';
import { CASE, RULING, baseDeps, git, makeKit, memoryCheckpoint, type Kit } from './testkit.js';

let kit: Kit;
const BRANCH = 'nightcourt/issue-AZ123';
const first = { case: CASE, ruling: RULING, attempt: 1 };
const appeal = { ...first, attempt: 2, appealEvidence: 'the gate still reports python:S4790' };
const SESSION_2 = sessionIdFor(CASE.id, 2);

/** Attempt 1 has run: its commit is pushed, PR #42 is open and `gh pr list` reports it as #7. */
beforeEach(async () => {
  kit = makeKit();
  kit.flag('tirion-edit', 'one');
  await fix(first, baseDeps(kit));
  kit.flag('tirion-edit', 'two');
});
afterEach(() => rmSync(kit.root, { recursive: true, force: true }));

const originLog = () =>
  git(join(kit.root, 'origin.git'), 'log', '--format=%s', `master..${BRANCH}`).split('\n');
const originFile = () => git(join(kit.root, 'origin.git'), 'show', `${BRANCH}:fix.txt`);
const creates = () => kit.ghCalls().split('pr create').length - 1;

function expectSamePr(res: FixResult): void {
  expect(res).toMatchObject({ outcome: 'pr_opened', prNumber: 7, attempt: 2, branch: BRANCH });
  expect(creates()).toBe(1);
}

/** Runs everything for real except the git or gh call that `crashes` picks. */
function crashingExec(crashes: (args: readonly string[]) => boolean): Exec {
  return async (cmd, args, opts) => {
    if (crashes(args)) throw new Error('crash');
    return nodeExec(cmd, args, opts);
  };
}

describe('appeals', () => {
  it('runs tirion with the evidence and adds a commit to the open PR', async () => {
    const cp = memoryCheckpoint();
    const res = await fix(appeal, baseDeps(kit, { checkpoint: cp }));
    expectSamePr(res);
    expect(res).toMatchObject({ path: 'new_task', exitCode: 0, tirionSessionId: SESSION_2 });
    expect(kit.calls()).toHaveLength(2);
    expect(kit.prompt(2)).toContain('the gate still reports python:S4790');
    expect(originLog()).toHaveLength(2);
    expect(originFile()).toBe('two');
    expect(git(kit.repo, 'log', '-1', '--format=%B', BRANCH)).toContain(
      'Night-Court-Attempt: AZ-0001#2',
    );
  });

  it('re-running the same appeal attempt is a no-op, even without a checkpoint', async () => {
    await fix(appeal, baseDeps(kit));
    const head = git(kit.repo, 'rev-parse', BRANCH);
    const res = await fix(appeal, baseDeps(kit));
    expectSamePr(res);
    expect(res.path).toBe('existing_pr');
    expect(kit.calls()).toHaveLength(2);
    expect(git(kit.repo, 'rev-parse', BRANCH)).toBe(head);
    expect(originLog()).toHaveLength(2);
  });

  it('a later appeal adds another commit', async () => {
    await fix(appeal, baseDeps(kit));
    kit.flag('tirion-edit', 'three');
    await fix({ ...appeal, attempt: 3 }, baseDeps(kit));
    expect(originLog()).toHaveLength(3);
    expect(originFile()).toBe('three');
  });

  it('pushes without re-running tirion after a crash between commit and push', async () => {
    const cp = memoryCheckpoint();
    const exec = crashingExec((args) => args.includes('push'));
    const crashed = await fix(appeal, baseDeps(kit, { checkpoint: cp, exec }));
    expect(crashed.outcome).toBe('error');
    expect(originLog()).toHaveLength(1);

    const res = await fix(appeal, baseDeps(kit, { checkpoint: cp }));
    expectSamePr(res);
    expect(kit.calls()).toHaveLength(2);
    expect(originLog()).toHaveLength(2);
    expect(originFile()).toBe('two');
  });

  it('commits the edits of a run that crashed before committing', async () => {
    const cp = memoryCheckpoint();
    const exec = crashingExec((args) => args.includes('commit'));
    await fix(appeal, baseDeps(kit, { checkpoint: cp, exec }));
    const res = await fix(appeal, baseDeps(kit, { checkpoint: cp }));
    expectSamePr(res);
    expect(res.path).toBe('resumed');
    expect(kit.calls().at(-1)).toBe(`resume ${SESSION_2}`);
    expect(originLog()).toHaveLength(2);
  });

  it('marks and pushes a commit tirion made itself, also after a crash', async () => {
    kit.flag('tirion-commit');
    const cp = memoryCheckpoint();
    const exec = crashingExec((args) => args.includes('--allow-empty'));
    await fix(appeal, baseDeps(kit, { checkpoint: cp, exec }));
    rmSync(join(kit.fakeDir, 'tirion-commit'));
    const res = await fix(appeal, baseDeps(kit, { checkpoint: cp }));
    expectSamePr(res);
    expect(originLog()).toEqual([
      expect.stringContaining('night-court'),
      'own',
      expect.any(String),
    ]);
  });

  it('builds on the pushed branch when the local one is gone', async () => {
    git(kit.repo, 'checkout', '-q', 'master');
    git(kit.repo, 'branch', '-q', '-D', BRANCH);
    expectSamePr(await fix(appeal, baseDeps(kit)));
    expect(originLog()).toHaveLength(2);
  });

  it('refuses to overwrite a branch that diverged from origin', async () => {
    const before = git(kit.repo, 'rev-parse', BRANCH);
    git(kit.repo, 'commit', '-q', '--amend', '-m', 'rewritten');
    const res = await fix(appeal, baseDeps(kit));
    expect(res.outcome).toBe('error');
    expect(kit.calls()).toHaveLength(1);
    expect(
      execFileSync('git', ['-C', join(kit.root, 'origin.git'), 'rev-parse', BRANCH], {
        encoding: 'utf8',
      }).trim(),
    ).toBe(before);
  });

  it('is incomplete, keeping the PR, when tirion changes nothing', async () => {
    rmSync(join(kit.fakeDir, 'tirion-edit'));
    const res = await fix(appeal, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'incomplete', prNumber: 7, retryable: false });
    expect(originLog()).toHaveLength(1);
  });

  it('keeps the PR on a killed run and finishes it on the next call', async () => {
    const cp = memoryCheckpoint();
    kit.setExits(143);
    const killed = await fix(appeal, baseDeps(kit, { checkpoint: cp }));
    expect(killed).toMatchObject({ outcome: 'incomplete', prNumber: 7, retryable: true });
    expectSamePr(await fix(appeal, baseDeps(kit, { checkpoint: cp })));
    expect(originLog()).toHaveLength(2);
  });

  it('opens the PR when the earlier attempts left none', async () => {
    rmSync(join(kit.fakeDir, 'pr'));
    const res = await fix(appeal, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'pr_opened', prNumber: 42 });
    expect(originLog()).toHaveLength(2);
  });
});
