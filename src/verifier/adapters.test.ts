import { describe, expect, it } from 'vitest';
import { createGhAdapter, createSonarAdapter, defaultExec, type ExecFn } from './index.js';

function fakeExec(states: string[], failMerge = false) {
  const calls: string[][] = [];
  const exec: ExecFn = (_file, args) => {
    calls.push([...args]);
    if (args[1] === 'merge') {
      return failMerge ? Promise.reject(new Error('boom')) : Promise.resolve('');
    }
    return Promise.resolve(JSON.stringify({ state: states.shift() ?? 'OPEN' }));
  };
  return { exec, calls };
}

describe('createGhAdapter', () => {
  it('merges an open PR with squash and an argument array', async () => {
    const f = fakeExec(['OPEN']);
    expect(await createGhAdapter({ repo: 'o/r', exec: f.exec }).mergeSquash(5)).toBe('merged');
    expect(f.calls.at(-1)).toEqual(['pr', 'merge', '5', '--squash', '--repo', 'o/r']);
  });
  it('reports already merged / closed without merging', async () => {
    const m = fakeExec(['MERGED']);
    expect(await createGhAdapter({ repo: 'o/r', exec: m.exec }).mergeSquash(5)).toBe(
      'already_merged',
    );
    const c = fakeExec(['CLOSED']);
    expect(await createGhAdapter({ repo: 'o/r', exec: c.exec }).mergeSquash(5)).toBe(
      'already_closed',
    );
    expect(c.calls.some((a) => a[1] === 'merge')).toBe(false);
  });
  it('recovers when the PR changed during a failed merge', async () => {
    const f = fakeExec(['OPEN', 'MERGED'], true);
    expect(await createGhAdapter({ repo: 'o/r', exec: f.exec }).mergeSquash(5)).toBe(
      'already_merged',
    );
    const g = fakeExec(['OPEN', 'CLOSED'], true);
    expect(await createGhAdapter({ repo: 'o/r', exec: g.exec }).mergeSquash(5)).toBe(
      'already_closed',
    );
  });
  it('rethrows a real merge failure', async () => {
    const f = fakeExec(['OPEN', 'OPEN'], true);
    await expect(createGhAdapter({ repo: 'o/r', exec: f.exec }).mergeSquash(5)).rejects.toThrow(
      'boom',
    );
  });
  it('rejects unexpected gh output', async () => {
    const exec: ExecFn = () => Promise.resolve('{"state":"WEIRD"}');
    await expect(createGhAdapter({ repo: 'o/r', exec }).prState(1)).rejects.toThrow();
  });
});

describe('defaultExec', () => {
  it('returns stdout and wraps failures', async () => {
    expect((await defaultExec('node', ['-e', 'process.stdout.write("hi")'])).trim()).toBe('hi');
    await expect(defaultExec('node', ['-e', 'process.exit(2)'])).rejects.toThrow('node failed');
  });
});

describe('createSonarAdapter', () => {
  it('delegates to the client', async () => {
    const a = createSonarAdapter({
      prGateStatus: () => Promise.resolve('OK'),
      listPrIssues: () => Promise.resolve([]),
    });
    expect(await a.prGateStatus('p', 1)).toBe('OK');
    expect(await a.listPrIssues('p', 1)).toEqual([]);
  });
});
