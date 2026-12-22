import { describe, expect, it } from 'vitest';
import type { Case, CourtEvent, FixAttempt, Ruling } from '../contracts/index.js';
import { createMockPorts, issuesToEvidence, verify, type VerifyDeps } from './index.js';

const PROJECT = 'org_project';
const courtCase: Case = {
  id: 'case-1',
  sonarIssueKey: 'K1',
  rule: 'python:S4790',
  severity: 'HIGH',
  file: 'a.py',
  message: 'm',
  tags: [],
  status: 'in_progress',
};
const ruling: Ruling = {
  caseId: 'case-1',
  verdict: 'EXPLOITABLE',
  pattern: 'weak-hash-security',
  confidence: 0.9,
  reasoning: 'r',
  citedPrecedents: [],
};
const first: FixAttempt = { attempt: 1, branch: 'fix/1', prNumber: 1001, outcome: 'pr_opened' };

function setup(opts: Parameters<typeof createMockPorts>[0], extra: Partial<VerifyDeps> = {}) {
  const ports = createMockPorts(opts);
  const events: CourtEvent[] = [];
  const sleeps: number[] = [];
  let clock = 1_800_000_000_000;
  const deps: VerifyDeps = {
    ...ports,
    projectKey: PROJECT,
    runId: 'run-1',
    emit: (e) => events.push(e),
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    ...extra,
  };
  const types = (): string[] => events.map((e) => e.type);
  return { ports, deps, events, sleeps, types };
}

describe('verify', () => {
  it('merges when the gate is OK', async () => {
    const s = setup({ gates: ['OK'] });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r).toMatchObject({ status: 'merged', appeals: 0, prNumber: 1001 });
    expect(s.ports.merged).toEqual([1001]);
    expect(s.types()).toEqual(['verify.passed']);
  });

  it('keeps polling PENDING/NONE with backoff, then merges', async () => {
    const s = setup({ gates: ['PENDING', 'NONE', 'OK'] });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r.status).toBe('merged');
    expect(s.sleeps).toEqual([30_000, 45_000]);
  });

  it('fail -> appeal -> pass', async () => {
    const s = setup({
      gates: ['ERROR', 'OK'],
      issues: [
        { key: 'I1', rule: 'x:S1', severity: 'HIGH', file: 'a.py', line: 3, message: 'bad' },
      ],
    });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r).toMatchObject({ status: 'merged', appeals: 1, prNumber: 1002 });
    expect(s.types()).toEqual(['verify.failed', 'appeal', 'handoff', 'verify.passed']);
    expect(s.ports.fixCalls[0]?.attempt).toBe(2);
    expect(s.ports.fixCalls[0]?.evidence?.[0]).toMatchObject({
      id: 'sonar-I1',
      kind: 'sonar_issue',
    });
    expect(s.ports.merged).toEqual([1002]);
  });

  it('hangs after two appeals and never merges', async () => {
    const s = setup({ gates: ['ERROR'] });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r).toMatchObject({ status: 'hung_jury', appeals: 2 });
    expect(r.attempts).toHaveLength(3);
    expect(s.ports.merged).toEqual([]);
    expect(s.types().filter((t) => t === 'appeal')).toHaveLength(2);
    expect(s.types().at(-1)).toBe('hung_jury');
  });

  it('hangs on gate timeout without merging', async () => {
    const s = setup({ gates: ['PENDING'] }, { timeoutMs: 100_000 });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r.status).toBe('hung_jury');
    expect(r.reason).toContain('timeout');
    expect(s.ports.merged).toEqual([]);
  });

  it('records an already merged PR', async () => {
    const s = setup({ initialState: 'merged' });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r.status).toBe('already_merged');
    expect(s.types()).toEqual(['verify.passed']);
    expect(s.ports.merged).toEqual([]);
  });

  it('records an already closed PR', async () => {
    const s = setup({ initialState: 'closed' });
    const r = await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps);
    expect(r.status).toBe('closed');
    expect(s.types()).toEqual(['verify.failed']);
  });

  it('handles a PR closed between gate and merge, and already merged at merge', async () => {
    const s = setup({ gates: ['OK'] });
    s.deps.gh = {
      prState: () => Promise.resolve('open'),
      mergeSquash: () => Promise.resolve('already_closed'),
    };
    expect((await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps)).status).toBe(
      'closed',
    );
    s.deps.gh = {
      prState: () => Promise.resolve('open'),
      mergeSquash: () => Promise.resolve('already_merged'),
    };
    expect((await verify({ case: courtCase, ruling, fixAttempt: first }, s.deps)).status).toBe(
      'already_merged',
    );
  });

  it('appeals when the fixer left no PR', async () => {
    const s = setup({ gates: ['OK'] });
    const noPr: FixAttempt = { attempt: 1, branch: 'fix/1', outcome: 'incomplete' };
    const r = await verify({ case: courtCase, ruling, fixAttempt: noPr }, s.deps);
    expect(r).toMatchObject({ status: 'merged', appeals: 1 });
    expect(s.ports.fixCalls[0]?.evidence?.[0]?.kind).toBe('note');
  });

  it('hangs without a PR when appeals are 0', async () => {
    const s = setup({}, { maxAppeals: 0, timestamp: () => '2026-12-22T00:00:00Z' });
    const noPr: FixAttempt = { attempt: 1, branch: 'fix/1', outcome: 'error' };
    const r = await verify({ case: courtCase, ruling, fixAttempt: noPr }, s.deps);
    expect(r.status).toBe('hung_jury');
    expect(r.prNumber).toBeUndefined();
    expect(s.events[0]?.ts).toBe('2026-12-22T00:00:00Z');
  });
});

describe('issuesToEvidence', () => {
  it('omits location when the issue has no line', () => {
    const [item] = issuesToEvidence([
      { key: 'K', rule: 'r', severity: 'LOW', file: 'f', message: 'm' },
    ]);
    expect(item?.location).toBeUndefined();
  });
});
