import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RUNS_DIR, StoreContext, assertSafeId, isSafeId } from './context.js';

describe('StoreContext', () => {
  it('defaults the root to .omega/runs under the working directory', () => {
    expect(DEFAULT_RUNS_DIR).toBe(join('.omega', 'runs'));
    expect(new StoreContext().root).toBe(resolve('.omega', 'runs'));
  });

  it('resolves a configured root and lays out runs, cases and steps under it', () => {
    const ctx = new StoreContext({ rootDir: '/tmp/x/runs' });
    expect(ctx.caseDir('run-1', 'case-1')).toBe('/tmp/x/runs/run-1/cases/case-1');
    expect(ctx.stepsDir('run-1')).toBe('/tmp/x/runs/run-1/steps');
  });

  it('uses the real clock by default', () => {
    const before = Date.now();
    expect(new StoreContext().now().getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('safe ids', () => {
  it.each(['case-17', 'AZ_issue.17', 'run-2026-12-22T010203Z', 'a'])('accepts %s', (id) => {
    expect(isSafeId(id)).toBe(true);
    expect(assertSafeId('caseId', id)).toBe(id);
  });

  it.each(['', '.', '..', '../x', 'a/b', 'a\\b', '.hidden', 'a b', 'x'.repeat(129), 'c:1'])(
    'rejects %j',
    (id) => {
      expect(isSafeId(id)).toBe(false);
      expect(() => assertSafeId('runId', id)).toThrow(/runId/);
    },
  );
});
