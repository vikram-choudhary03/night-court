import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointStore } from '../store/index.js';
import { storeCheckpoint } from './checkpoint.js';
import { nodeExec, omegaExec, pickEnv } from './exec.js';
import { prNumberFromUrl } from './git.js';
import { branchFor, buildResumeText, buildTaskText, prBody, prTitle } from './prompt.js';
import { buildTirionArgs, classifyExit, parseResult, sessionIdFor } from './tirion.js';
import { CASE, RULING, makeKit, type Kit } from './testkit.js';

describe('classifyExit', () => {
  it.each([
    [0, null, 'done'],
    [1, null, 'incomplete'],
    [2, null, 'usage-error'],
    [3, null, 'not-found'],
    [75, null, 'retry-safe'],
    [130, null, 'killed'],
    [143, null, 'killed'],
    [99, null, 'unknown'],
    [null, 'SIGTERM', 'killed'],
    [null, null, 'unknown'],
  ] as const)('%s/%s -> %s', (code, signal, cls) => {
    expect(classifyExit(code, signal)).toBe(cls);
  });
});

describe('tirion helpers', () => {
  it('derives a stable session id per case and attempt', () => {
    expect(sessionIdFor('AZ-1', 1)).toBe(sessionIdFor('AZ-1', 1));
    expect(sessionIdFor('AZ-1', 1)).not.toBe(sessionIdFor('AZ-1', 2));
    expect(sessionIdFor('AZ-1', 1)).toMatch(/^sess_[0-9a-f]{16}$/);
  });

  it('parses a cancelled result and rejects garbage', () => {
    const ok = parseResult(
      '{"schema_version":1,"session_id":"s","outcome":{"status":"cancelled"}}',
    );
    expect(ok?.outcome.status).toBe('cancelled');
    expect(parseResult('not json')).toBeUndefined();
    expect(parseResult('{"schema_version":1}')).toBeUndefined();
  });

  it('builds new and resume arguments', () => {
    const o = {
      repoDir: '/r',
      resultFile: '/f',
      sessionId: 'sess_1',
      model: 'm',
      maxModelRequests: 5,
      timeoutSeconds: 900,
    };
    expect(buildTirionArgs({ ...o, resume: false }).slice(0, 2)).toEqual([
      '--session-id',
      'sess_1',
    ]);
    expect(buildTirionArgs({ ...o, resume: true }).slice(0, 2)).toEqual(['--resume', 'sess_1']);
    expect(buildTirionArgs({ ...o, resume: true, allowNetwork: 'x.org' })).toContain(
      '--allow-network=x.org',
    );
  });
});

describe('prompt and PR text', () => {
  it('names branch, title and body', () => {
    expect(branchFor('AZ123')).toBe('nightcourt/issue-AZ123');
    expect(prTitle(CASE)).toBe('fix(security): python:S4790 in src/a.py [night-court #AZ-0001]');
    expect(prBody(CASE, RULING)).toContain('Cited precedents: P-1');
    expect(prBody(CASE, { ...RULING, citedPrecedents: [] })).not.toContain('Cited');
  });

  it('includes evidence, no line when unknown, and the resume preface', () => {
    const { line: _line, ...noLine } = CASE;
    const text = buildTaskText({ case: noLine, ruling: RULING, evidence: 'EVID' });
    expect(text).toContain('in src/a.py.');
    expect(text).toContain('EVID');
    expect(buildTaskText({ case: CASE, ruling: RULING })).toContain('src/a.py:3');
    expect(buildResumeText({ case: CASE, ruling: RULING })).toContain('You were interrupted');
  });
});

describe('prNumberFromUrl', () => {
  it('reads the trailing number', () => {
    expect(prNumberFromUrl('https://github.com/o/r/pull/42\n')).toBe(42);
    expect(prNumberFromUrl('https://github.com/o/r/pull/x')).toBeUndefined();
  });
});

describe('exec', () => {
  it('pickEnv copies only named variables and adds extras', () => {
    expect(pickEnv({ A: '1', B: '2' }, ['A', 'C'], { X: 'y' })).toEqual({ A: '1', X: 'y' });
  });

  it('nodeExec captures output and reports a missing command as 127', async () => {
    const env = { PATH: process.env['PATH'] ?? '' };
    const ok = await nodeExec(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
      env,
      stdin: 'hi',
    });
    expect(ok).toMatchObject({ code: 0, stdout: 'hi' });
    const missing = await nodeExec('nc-no-such-command', [], { env });
    expect(missing.code).toBe(127);
  });

  it('omegaExec runs a shell subagent, hides host env and maps failure and timeout', async () => {
    process.env['NC_HOST_ONLY'] = 'secret-ish';
    const script =
      'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{console.log(s+":"+process.env.NC_HOST_ONLY+":"+process.env.EXPLICIT);process.exit(Number(process.env.EXIT??0))})';
    try {
      const env = { PATH: process.env['PATH'] ?? '', EXPLICIT: 'yes' };
      const ok = await omegaExec(process.execPath, ['-e', script], { env, stdin: 'task' });
      expect(ok).toMatchObject({ code: 0, stdout: 'task:undefined:yes\n' });
      const failed = await omegaExec(process.execPath, ['-e', script], {
        env: { ...env, EXIT: '75' },
        stdin: 'x',
      });
      expect(failed.code).toBe(75);
      const slow = await omegaExec(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], {
        env,
        timeoutMs: 700,
      });
      expect(slow.code).toBe(143);
    } finally {
      delete process.env['NC_HOST_ONLY'];
    }
  });
});

describe('storeCheckpoint', () => {
  let kit: Kit;
  beforeEach(() => {
    kit = makeKit();
  });
  afterEach(() => rmSync(kit.root, { recursive: true, force: true }));

  it('creates a checkpoint, merges progress per attempt and keeps other state', async () => {
    const store = new CheckpointStore({ rootDir: kit.root });
    const first = storeCheckpoint(store, 'run1', 'AZ-1', 1);
    expect(await first.load()).toEqual({});
    await first.save({ tirionSessionId: 'sess_a' });
    await first.save({ prNumber: 5 });
    await storeCheckpoint(store, 'run1', 'AZ-1', 2).save({ prNumber: 9 });
    expect(await first.load()).toEqual({ tirionSessionId: 'sess_a', prNumber: 5 });
    const cp = await store.load('run1', 'AZ-1');
    expect(cp).toMatchObject({ nextStep: 'fix', attempt: 1 });
    expect(Object.keys((cp?.state['fixer'] as object) ?? {})).toEqual(['1', '2']);
  });
});
