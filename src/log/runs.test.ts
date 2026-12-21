import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findLatestRunDir, findRunDir, runDirPath } from './runs.js';

describe('run directories', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'nc-runs-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Creates runs/<date>/<runId>/, with an events file last written at `seconds` if given. */
  async function makeRun(date: string, runId: string, seconds?: number): Promise<string> {
    const dir = join(root, date, runId);
    await mkdir(dir, { recursive: true });
    if (seconds !== undefined) {
      const file = join(dir, 'events.jsonl');
      await writeFile(file, '');
      await utimes(file, seconds, seconds);
    }
    return dir;
  }

  it('builds runs/<date>/<runId> from safe parts only', () => {
    expect(runDirPath(root, '2026-12-22', 'run-1')).toBe(join(root, '2026-12-22', 'run-1'));
    expect(() => runDirPath(root, '2026-12-22', 'a/b')).toThrow(/safe directory name/);
    expect(() => runDirPath(root, '2026-12-22', 'a..b')).toThrow(/safe directory name/);
    expect(() => runDirPath(root, '../2026-12-22', 'run-1')).toThrow(/YYYY-MM-DD/);
  });

  it('finds no run in a missing or empty runs root', async () => {
    expect(await findLatestRunDir(join(root, 'missing'))).toBeUndefined();
    expect(await findLatestRunDir(root)).toBeUndefined();
    expect(await findRunDir(root, 'run-1')).toBeUndefined();
  });

  it('finds an existing run by id under any date', async () => {
    const dir = await makeRun('2026-12-20', 'run-a');
    await makeRun('2026-12-21', 'run-b');
    expect(await findRunDir(root, 'run-a')).toBe(dir);
    await expect(findRunDir(root, '..')).rejects.toThrow(/safe directory name/);
  });

  it('picks the run whose events file was written last', async () => {
    await makeRun('2026-12-20', 'old', 1_000);
    const active = await makeRun('2026-12-20', 'still-running', 3_000);
    await makeRun('2026-12-21', 'finished', 2_000);
    await writeFile(join(root, 'README.txt'), 'not a run');
    await mkdir(join(root, 'not-a-date', 'run-x'), { recursive: true });
    expect(await findLatestRunDir(root)).toBe(active);
  });

  it('falls back to the run directory time before the first event', async () => {
    const fresh = await makeRun('2026-12-22', 'fresh');
    await makeRun('2026-12-21', 'earlier', 1_000);
    expect(await findLatestRunDir(root)).toBe(fresh);
  });

  it('breaks ties by later date, then later run id', async () => {
    await makeRun('2026-12-21', 'a', 5_000);
    await makeRun('2026-12-22', 'a', 5_000);
    const winner = await makeRun('2026-12-22', 'b', 5_000);
    expect(await findLatestRunDir(root)).toBe(winner);
  });

  it('defaults to the configured runs root', async () => {
    const previous = process.env.NIGHT_COURT_RUNS_DIR;
    process.env.NIGHT_COURT_RUNS_DIR = root;
    try {
      const dir = await makeRun('2026-12-22', 'env-run', 1_000);
      expect(await findLatestRunDir()).toBe(dir);
    } finally {
      if (previous === undefined) delete process.env.NIGHT_COURT_RUNS_DIR;
      else process.env.NIGHT_COURT_RUNS_DIR = previous;
    }
  });

  it('reports file-system errors other than a missing path', async () => {
    const file = join(root, 'plain-file');
    await writeFile(file, '');
    await expect(findLatestRunDir(file)).rejects.toThrow(/ENOTDIR/);
  });
});
