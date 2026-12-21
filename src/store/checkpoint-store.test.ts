import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Checkpoint } from '../contracts/index.js';
import { CheckpointStore, nodeFs, type CorruptFile } from './index.js';

const RUN = 'run-2026-12-22';
const FIXED_NOW = new Date('2026-12-22T03:04:05.000Z');

let root: string;
let corrupt: CorruptFile[];
let store: CheckpointStore;

function checkpoint(caseId: string, patch: Partial<Checkpoint> = {}): Checkpoint {
  return {
    runId: RUN,
    caseId,
    nextStep: 'argue',
    attempt: 1,
    completedSteps: ['intake', 'investigate'],
    state: { note: `state of ${caseId}` },
    savedAt: '2026-12-22T01:00:00.000Z',
    ...patch,
  };
}

function checkpointPath(caseId: string): string {
  return join(root, RUN, 'cases', caseId, 'checkpoint.json');
}

function openStore(): CheckpointStore {
  return new CheckpointStore({
    rootDir: root,
    onCorrupt: (issue) => corrupt.push(issue),
    now: () => FIXED_NOW,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nc-store-cp-'));
  corrupt = [];
  store = openStore();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('CheckpointStore save/load', () => {
  it('round-trips a checkpoint', async () => {
    await store.save(checkpoint('case-1'));
    expect(await store.load(RUN, 'case-1')).toEqual(checkpoint('case-1'));
  });

  it('returns undefined for a case without a checkpoint', async () => {
    expect(await store.load(RUN, 'case-404')).toBeUndefined();
    expect(corrupt).toEqual([]);
  });

  it('rejects an invalid checkpoint without writing it', async () => {
    const invalid = { ...checkpoint('case-1'), attempt: 0 };
    await expect(store.save(invalid)).rejects.toThrow();
    expect(await store.load(RUN, 'case-1')).toBeUndefined();
  });

  it('rejects ids that are not safe path segments', async () => {
    await expect(store.save(checkpoint('../escape'))).rejects.toThrow(/caseId/);
    await expect(store.load('../other', 'case-1')).rejects.toThrow(/runId/);
  });
});

describe('CheckpointStore crash safety', () => {
  it('ignores a temp file left by a crash between write and rename', async () => {
    await store.save(checkpoint('case-1'));
    const dir = join(root, RUN, 'cases', 'case-1');
    // A crash after the temp file was fully written and fsynced, before the rename...
    const complete = JSON.stringify(checkpoint('case-1', { nextStep: 'judge' }));
    await writeFile(join(dir, '.checkpoint.json.11111111-crash.tmp'), complete);
    // ...and one during the write itself.
    await writeFile(join(dir, '.checkpoint.json.22222222-crash.tmp'), complete.slice(0, 20));

    const reopened = openStore();
    expect(await reopened.load(RUN, 'case-1')).toEqual(checkpoint('case-1'));
    expect(await reopened.listIncomplete(RUN)).toEqual([checkpoint('case-1')]);
    expect(corrupt).toEqual([]);
  });

  it('treats a crash before the first rename as no checkpoint', async () => {
    const dir = join(root, RUN, 'cases', 'case-1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '.checkpoint.json.33333333-crash.tmp'), '{"runId":');

    expect(await store.load(RUN, 'case-1')).toBeUndefined();
    expect(await store.listIncomplete(RUN)).toEqual([]);
    expect(corrupt).toEqual([]);
  });

  it('keeps the previous checkpoint when a save crashes before the rename', async () => {
    await store.save(checkpoint('case-1'));
    const crashing = new CheckpointStore({
      rootDir: root,
      fs: {
        ...nodeFs,
        rename: () => Promise.reject(new Error('simulated crash')),
        remove: () => Promise.resolve(), // a dead process cleans nothing up
      },
    });

    await expect(crashing.save(checkpoint('case-1', { nextStep: 'judge' }))).rejects.toThrow(
      'simulated crash',
    );
    const files = await readdir(join(root, RUN, 'cases', 'case-1'));
    expect(files.filter((f) => f.endsWith('.tmp'))).toHaveLength(1);
    expect(await openStore().load(RUN, 'case-1')).toEqual(checkpoint('case-1'));
  });

  it('leaves one valid checkpoint after concurrent saves', async () => {
    const versions = Array.from({ length: 25 }, (_, i) => checkpoint('case-1', { attempt: i + 1 }));
    await Promise.all(versions.map((cp) => store.save(cp)));

    expect(versions).toContainEqual(await store.load(RUN, 'case-1'));
    expect(await readdir(join(root, RUN, 'cases', 'case-1'))).toEqual(['checkpoint.json']);
  });
});

describe('CheckpointStore corrupt files', () => {
  it.each([
    ['truncated JSON', '{"runId":"run', 'invalid-json'],
    ['an empty file', '', 'invalid-json'],
    [
      'a schema violation',
      JSON.stringify({ ...checkpoint('case-1'), attempt: -1 }),
      'invalid-schema',
    ],
    ['a checkpoint of another case', JSON.stringify(checkpoint('case-2')), 'mismatch'],
  ])('treats %s as absent and reports it', async (_label, content, reason) => {
    await mkdir(join(root, RUN, 'cases', 'case-1'), { recursive: true });
    await writeFile(checkpointPath('case-1'), content);

    expect(await store.load(RUN, 'case-1')).toBeUndefined();
    expect(corrupt).toEqual([
      { path: checkpointPath('case-1'), reason, message: expect.any(String) as string },
    ]);
  });

  it('skips a corrupt checkpoint in the resume listing and reports it', async () => {
    await store.save(checkpoint('case-1'));
    await store.save(checkpoint('case-2'));
    await writeFile(checkpointPath('case-2'), '{"trunc');

    expect(await store.listIncomplete(RUN)).toEqual([checkpoint('case-1')]);
    expect(corrupt.map((c) => c.path)).toEqual([checkpointPath('case-2')]);
  });

  it('works without a corrupt-file callback', async () => {
    await mkdir(join(root, RUN, 'cases', 'case-1'), { recursive: true });
    await writeFile(checkpointPath('case-1'), 'nope');
    expect(await new CheckpointStore({ rootDir: root }).load(RUN, 'case-1')).toBeUndefined();
  });

  it('fails loudly when the checkpoint cannot be read at all', async () => {
    await mkdir(checkpointPath('case-1'), { recursive: true }); // a directory, not a file
    await expect(store.load(RUN, 'case-1')).rejects.toThrow();
  });

  it('fails loudly when the run directory is unreadable', async () => {
    await mkdir(join(root, RUN), { recursive: true });
    await writeFile(join(root, RUN, 'cases'), 'not a directory');
    await expect(store.listIncomplete(RUN)).rejects.toThrow();
  });
});

describe('CheckpointStore resume', () => {
  it('lists incomplete cases sorted by id, skipping done ones and other runs', async () => {
    await store.save(checkpoint('case-3', { nextStep: 'fix' }));
    await store.save(checkpoint('case-1'));
    await store.save(checkpoint('case-2', { nextStep: 'done' }));
    await store.save(checkpoint('case-9', { runId: 'run-other' }));

    const incomplete = await store.listIncomplete(RUN);
    expect(incomplete.map((cp) => cp.caseId)).toEqual(['case-1', 'case-3']);
  });

  it('lists nothing for an unknown run', async () => {
    expect(await store.listIncomplete('run-never')).toEqual([]);
  });

  it('ignores stray entries in the cases directory', async () => {
    await store.save(checkpoint('case-1'));
    await writeFile(join(root, RUN, 'cases', '.case-0.tmp'), 'x');
    await mkdir(join(root, RUN, 'cases', 'case-empty'));

    expect((await store.listIncomplete(RUN)).map((cp) => cp.caseId)).toEqual(['case-1']);
  });

  it('marks a case done durably, so a restarted store no longer lists it', async () => {
    await store.save(checkpoint('case-1'));
    await store.save(checkpoint('case-2'));

    const done = await store.markDone(RUN, 'case-1');
    expect(done).toEqual(
      checkpoint('case-1', { nextStep: 'done', savedAt: FIXED_NOW.toISOString() }),
    );

    const restarted = openStore();
    expect(await restarted.load(RUN, 'case-1')).toEqual(done);
    expect((await restarted.listIncomplete(RUN)).map((cp) => cp.caseId)).toEqual(['case-2']);
  });

  it('markDone is idempotent and does not rewrite a done checkpoint', async () => {
    const already = checkpoint('case-1', { nextStep: 'done' });
    await store.save(already);
    expect(await store.markDone(RUN, 'case-1')).toEqual(already);
    expect(await store.load(RUN, 'case-1')).toEqual(already);
  });

  it('markDone refuses a case without a readable checkpoint', async () => {
    await expect(store.markDone(RUN, 'case-404')).rejects.toThrow(/No readable checkpoint/);
  });
});
