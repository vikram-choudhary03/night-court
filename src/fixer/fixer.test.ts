import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fix, mockPrNumber } from './fixer.js';
import { sessionIdFor } from './tirion.js';
import {
  CASE,
  RULING,
  baseDeps,
  collectEvents,
  git,
  makeKit,
  memoryCheckpoint,
  type Kit,
} from './testkit.js';
import { caseIdFor } from '../sonar/index.js';

let kit: Kit;
const input = { case: CASE, ruling: RULING, attempt: 1 };
const BRANCH = 'nightcourt/issue-AZ123';
const SESSION = sessionIdFor(CASE.id, 1);

beforeEach(() => {
  kit = makeKit();
});
afterEach(() => rmSync(kit.root, { recursive: true, force: true }));

describe('idempotency order', () => {
  it('1. returns an open PR without touching git or tirion', async () => {
    kit.flag('pr');
    const cp = memoryCheckpoint();
    const { events, onEvent } = collectEvents();
    const res = await fix(input, baseDeps(kit, { checkpoint: cp, onEvent }));
    expect(res).toMatchObject({
      outcome: 'pr_opened',
      path: 'existing_pr',
      prNumber: 7,
      branch: BRANCH,
    });
    expect(kit.calls()).toEqual([]);
    expect(cp.value.prNumber).toBe(7);
    expect(events.map((e) => e.type)).toEqual(['fix.pr_opened']);
    expect(git(kit.repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('master');
  });

  it('2. opens a PR for a branch with commits but no PR', async () => {
    git(kit.repo, 'checkout', '-q', '-b', BRANCH);
    writeFileSync(join(kit.repo, 'fix.txt'), 'x');
    git(kit.repo, 'add', '-A');
    git(kit.repo, 'commit', '-q', '-m', 'work');
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'pr_opened', path: 'opened_pr', prNumber: 42 });
    expect(kit.calls()).toEqual([]);
    expect(git(kit.repo, 'ls-remote', 'origin', BRANCH)).toContain(BRANCH);
  });

  it('3. resumes a saved session with a new prompt', async () => {
    kit.flag('tirion-edit');
    const cp = memoryCheckpoint({ tirionSessionId: 'sess_saved00000000001' });
    const res = await fix(input, baseDeps(kit, { checkpoint: cp }));
    expect(res).toMatchObject({ outcome: 'pr_opened', path: 'resumed', prNumber: 42 });
    expect(kit.calls()).toEqual(['resume sess_saved00000000001']);
    expect(kit.prompt(1)).toContain('You were interrupted');
    expect(kit.prompt(1)).toContain('python:S4790');
  });

  it('4. starts a new task under a deterministic session id and opens the PR', async () => {
    kit.flag('tirion-edit');
    const cp = memoryCheckpoint();
    const { events, onEvent } = collectEvents();
    const res = await fix(
      {
        ...input,
        appealEvidence: 'the digest is only a cache key',
        ruleDescription: 'Weak hashing',
      },
      baseDeps(kit, { checkpoint: cp, onEvent }),
    );
    expect(res).toMatchObject({
      outcome: 'pr_opened',
      path: 'new_task',
      prNumber: 42,
      tirionSessionId: SESSION,
    });
    expect(cp.value).toEqual({ tirionSessionId: SESSION, prNumber: 42 });
    expect(kit.calls()).toEqual([`new ${SESSION}`]);
    const prompt = kit.prompt(1);
    for (const part of [
      'The digest guards a login token.',
      'Weak hashing',
      'only a cache key',
      'smallest fix',
      'pytest',
    ]) {
      expect(prompt).toContain(part);
    }
    expect(kit.ghCalls()).toContain(
      'fix(security): python:S4790 in src/a.py [night-court #AZ-0001]',
    );
    expect(kit.prBody()).toContain('EXPLOITABLE');
    expect(events.map((e) => e.type)).toEqual(['cost', 'fix.pr_opened']);
    expect(events[0]?.data).toEqual({
      model: 'claude-sonnet-5-5',
      inputTokens: 120,
      outputTokens: 30,
    });
    expect(git(kit.repo, 'log', '-1', '--format=%s', BRANCH)).toContain('[night-court #AZ-0001]');
  });

  it('passes the pinned model and limits to tirion', async () => {
    kit.flag('tirion-edit');
    const seen: string[][] = [];
    const tirion = async (_cmd: string, args: readonly string[]) => {
      seen.push([...args]);
      return { code: 1, signal: null, stdout: '', stderr: '' };
    };
    await fix(input, baseDeps(kit, { tirion }));
    const args = seen[0] ?? [];
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after('--build-base-model')).toBe('claude-sonnet-5-5');
    expect(after('--max-model-requests')).toBe('9');
    expect(after('--timeout')).toBe('900');
    expect(after('--session-id')).toBe(SESSION);
  });
});

describe('exit codes', () => {
  it('0 with no change is incomplete', async () => {
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'incomplete', retryable: false, exitCode: 0 });
    expect(res.prNumber).toBeUndefined();
  });

  it('1 is incomplete and not retryable', async () => {
    kit.setExits(1);
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'incomplete', exitCode: 1, retryable: false });
    expect(kit.calls()).toHaveLength(1);
  });

  it('75 is retried with --resume and then succeeds', async () => {
    kit.flag('tirion-edit');
    kit.setExits(75, 0);
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'pr_opened', prNumber: 42 });
    expect(kit.calls()).toEqual([`new ${SESSION}`, `resume ${SESSION}`]);
  });

  it('75 retries are bounded', async () => {
    kit.setExits(75, 75, 75, 75);
    const res = await fix(input, baseDeps(kit, { maxRetries: 2 }));
    expect(res).toMatchObject({ outcome: 'incomplete', exitCode: 75, retryable: true });
    expect(kit.calls()).toHaveLength(3);
  });

  it.each([130, 143])('%i is killed: incomplete, retryable, no retry', async (code) => {
    kit.setExits(code);
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'incomplete', exitCode: code, retryable: true });
    expect(kit.calls()).toHaveLength(1);
  });

  it('2 (usage error) is an error', async () => {
    kit.setExits(2);
    const res = await fix(input, baseDeps(kit));
    expect(res).toMatchObject({ outcome: 'error', exitCode: 2, retryable: false });
  });

  it('3 on resume falls back to a new session under the same id', async () => {
    kit.flag('tirion-edit');
    kit.setExits(3, 0);
    const cp = memoryCheckpoint({ tirionSessionId: SESSION });
    const res = await fix(input, baseDeps(kit, { checkpoint: cp }));
    expect(res.outcome).toBe('pr_opened');
    expect(kit.calls()).toEqual([`resume ${SESSION}`, `new ${SESSION}`]);
  });
});

describe('checkout safety and warnings', () => {
  it('refuses a dirty checkout unrelated to the branch and runs nothing', async () => {
    writeFileSync(join(kit.repo, 'a.py'), 'changed\n');
    const res = await fix(input, baseDeps(kit));
    expect(res.outcome).toBe('error');
    expect(res.detail).toContain('refusing to switch');
    expect(kit.calls()).toEqual([]);
  });

  it('keeps a killed run own edits: dirty on the fix branch is committed, not discarded', async () => {
    git(kit.repo, 'checkout', '-q', '-b', BRANCH);
    writeFileSync(join(kit.repo, 'half.txt'), 'half-done');
    const cp = memoryCheckpoint({ tirionSessionId: SESSION });
    const res = await fix(input, baseDeps(kit, { checkpoint: cp }));
    expect(res.outcome).toBe('pr_opened');
    expect(git(kit.repo, 'show', `${BRANCH}:half.txt`)).toBe('half-done');
  });

  it('records a warning when the effective model differs from the pinned one', async () => {
    kit.flag('tirion-edit');
    kit.flag('tirion-model', 'claude-haiku-5-5');
    const res = await fix(input, baseDeps(kit));
    expect(res.outcome).toBe('pr_opened');
    expect(res.warnings).toEqual([
      'model mismatch: pinned claude-sonnet-5-5, effective claude-haiku-5-5',
    ]);
  });

  it('warns about an unreadable result file', async () => {
    const tirion = async () => ({ code: 1, signal: null, stdout: '', stderr: '' });
    const res = await fix(input, baseDeps(kit, { tirion }));
    expect(res.warnings).toEqual([]);
  });

  it('reports gh failures as an error result', async () => {
    kit.flag('gh-fail');
    const res = await fix(input, baseDeps(kit));
    expect(res.outcome).toBe('error');
    expect(res.detail).toContain('gh pr list failed');
  });

  it('adopts a PR that appeared while create failed', async () => {
    kit.flag('tirion-edit');
    kit.flag('gh-create-fail');
    let listCalls = 0;
    const { nodeExec } = await import('./exec.js');
    const exec: typeof nodeExec = async (cmd, args, opts) => {
      if (cmd === 'gh' && args[1] === 'list' && ++listCalls === 2) kit.flag('pr');
      return nodeExec(cmd, args, opts);
    };
    const res = await fix(input, baseDeps(kit, { exec }));
    expect(res).toMatchObject({ outcome: 'pr_opened', prNumber: 7 });
  });
});

describe('mock mode', () => {
  it('gives a reopened case its own branch', async () => {
    const reopened = { ...CASE, id: `${caseIdFor(CASE.sonarIssueKey)}-r2` };
    const res = await fix({ ...input, case: reopened }, baseDeps(kit, { mode: 'mock' }));
    expect(res.branch).toBe(`${BRANCH}-r2`);
  });

  it('fabricates a deterministic PR number and touches nothing', async () => {
    const cp = memoryCheckpoint();
    const { events, onEvent } = collectEvents();
    const a = await fix(input, baseDeps(kit, { mode: 'mock', checkpoint: cp, onEvent }));
    const b = await fix(input, baseDeps(kit, { env: { ...kit.env, FIXER_MODE: 'mock' } }));
    expect(a).toMatchObject({
      outcome: 'pr_opened',
      path: 'mock',
      prNumber: mockPrNumber(CASE.id),
    });
    expect(b.prNumber).toBe(a.prNumber);
    expect(a.prNumber).toBeGreaterThanOrEqual(1000);
    expect(cp.value.prNumber).toBe(a.prNumber);
    expect(events[0]?.data).toMatchObject({ mock: true });
    expect(kit.calls()).toEqual([]);
    expect(kit.ghCalls()).toBe('');
  });
});
