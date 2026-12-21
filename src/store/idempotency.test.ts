import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CaseStep } from '../contracts/index.js';
import { StepLedger, stepKey, type CorruptFile } from './index.js';

const RUN = 'run-1';

let root: string;
let corrupt: CorruptFile[];

function openLedger(runId = RUN): StepLedger {
  return new StepLedger(runId, {
    rootDir: root,
    onCorrupt: (issue) => corrupt.push(issue),
    now: () => new Date('2026-12-22T00:00:00.000Z'),
  });
}

async function markerFiles(): Promise<string[]> {
  return readdir(join(root, RUN, 'steps'));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nc-store-steps-'));
  corrupt = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('stepKey', () => {
  it('joins case, step and attempt', () => {
    expect(stepKey('case-17', 'fix', 2)).toBe('case-17:fix:2');
  });

  it('gives every step and attempt its own key', () => {
    const keys = new Set([
      stepKey('case-1', 'fix', 1),
      stepKey('case-1', 'fix', 2),
      stepKey('case-1', 'verify', 1),
      stepKey('case-2', 'fix', 1),
    ]);
    expect(keys.size).toBe(4);
  });

  it.each([
    ['an unsafe case id', 'a/b', 'fix', 1],
    ['an unknown step', 'case-1', 'appeal', 1],
    ['attempt 0', 'case-1', 'fix', 0],
    ['a fractional attempt', 'case-1', 'fix', 1.5],
  ])('rejects %s', (_label, caseId, step, attempt) => {
    expect(() => stepKey(caseId, step as CaseStep, attempt)).toThrow();
  });
});

describe('StepLedger', () => {
  it('is not done until marked, then done, also after a restart', async () => {
    const key = stepKey('case-1', 'fix', 1);
    const ledger = openLedger();
    expect(await ledger.alreadyDone(key)).toBe(false);

    await ledger.markStepDone(key);
    expect(await ledger.alreadyDone(key)).toBe(true);
    expect(await openLedger().alreadyDone(key)).toBe(true);
    expect(await ledger.alreadyDone(stepKey('case-1', 'fix', 2))).toBe(false);
  });

  it('scopes keys to its run', async () => {
    const key = stepKey('case-1', 'fix', 1);
    await openLedger('run-1').markStepDone(key);
    expect(await openLedger('run-2').alreadyDone(key)).toBe(false);
  });

  it('marking twice keeps the first marker', async () => {
    const key = stepKey('case-1', 'judge', 1);
    await openLedger().markStepDone(key);
    await openLedger().markStepDone(key);
    expect(await markerFiles()).toHaveLength(1);
  });

  it('survives concurrent marks of the same and different keys', async () => {
    const ledger = openLedger();
    const keys = (['intake', 'investigate', 'argue'] as const).map((s) => stepKey('case-1', s, 1));
    await Promise.all([...keys, ...keys, ...keys].map((key) => ledger.markStepDone(key)));

    for (const key of keys) expect(await ledger.alreadyDone(key)).toBe(true);
    expect((await markerFiles()).every((f) => /^[0-9a-f]{64}\.json$/.test(f))).toBe(true);
    expect(await markerFiles()).toHaveLength(3);
  });

  it('treats a corrupt marker as not done and reports it', async () => {
    const key = stepKey('case-1', 'fix', 1);
    const ledger = openLedger();
    await ledger.markStepDone(key);
    const [marker] = await markerFiles();
    await writeFile(join(root, RUN, 'steps', marker ?? ''), '{"key":"case-1:fi');

    expect(await ledger.alreadyDone(key)).toBe(false);
    expect(corrupt).toMatchObject([{ reason: 'invalid-json' }]);
  });

  it('treats a marker recorded for another key as not done', async () => {
    const ledger = openLedger();
    await ledger.markStepDone(stepKey('case-1', 'fix', 1));
    const [marker] = await markerFiles();
    const other = JSON.stringify({ key: 'case-9:fix:1', doneAt: '2026-12-22T00:00:00.000Z' });
    await writeFile(join(root, RUN, 'steps', marker ?? ''), other);

    expect(await ledger.alreadyDone(stepKey('case-1', 'fix', 1))).toBe(false);
    expect(corrupt).toMatchObject([{ reason: 'mismatch' }]);
  });

  it('refuses an empty key and an unsafe run id', async () => {
    await expect(openLedger().markStepDone('')).rejects.toThrow(/empty/);
    expect(() => openLedger('../x')).toThrow(/runId/);
  });

  it('runOnce runs an effect once, also across restarts', async () => {
    const key = stepKey('case-1', 'fix', 1);
    let runs = 0;
    const effect = (): Promise<void> => {
      runs += 1;
      return Promise.resolve();
    };

    expect(await openLedger().runOnce(key, effect)).toBe(true);
    expect(await openLedger().runOnce(key, effect)).toBe(false);
    expect(runs).toBe(1);
  });

  it('runOnce does not mark a step whose effect failed', async () => {
    const key = stepKey('case-1', 'fix', 1);
    const ledger = openLedger();
    await expect(ledger.runOnce(key, () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    expect(await ledger.alreadyDone(key)).toBe(false);
  });
});
