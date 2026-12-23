import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLatestRunDir, readEvents } from '../log/index.js';
import { COURT_PID_FILE } from '../tui/source.js';
import { COURT_USAGE, courtMain, type CourtCliDeps } from './court.js';

async function capture(extra: CourtCliDeps = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nc-cli-'));
  const out: string[] = [];
  const err: string[] = [];
  const deps: CourtCliDeps = {
    env: {},
    runsRoot: join(root, 'runs'),
    mockRoot: join(root, 'mock'),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...extra,
  };
  return { out, err, deps, runsRoot: join(root, 'runs') };
}

describe('npm run court', () => {
  it('holds a mock night offline and then has nothing to resume', async () => {
    const { out, deps, runsRoot } = await capture();
    await expect(courtMain(['--new', '--mock-models'], deps)).resolves.toBe(0);
    expect(out[0]).toContain('3 of 3 case(s) heard, 0 failed');
    await expect(courtMain([], deps)).resolves.toBe(0);
    expect(out[1]).toContain('already finished');
    const runDir = (await findLatestRunDir(runsRoot)) ?? '';
    await expect(readFile(join(runDir, 'minutes.md'), 'utf8')).resolves.toContain('issue-MOCK2');
  });

  it('takes the mock directory and delay from the environment', async () => {
    const { deps, runsRoot } = await capture();
    const dir = await mkdtemp(join(tmpdir(), 'nc-cli-mock-'));
    const env = { NIGHT_COURT_MOCK_DIR: dir, NIGHT_COURT_MOCK_DELAY_MS: '1' };
    const code = await courtMain(['--new', '--mock-models'], {
      ...deps,
      env,
      mockRoot: undefined,
    });
    expect(code).toBe(0);
    const runId = basename((await findLatestRunDir(runsRoot)) ?? '');
    await expect(readFile(join(dir, runId, 'github.jsonl'), 'utf8')).resolves.toContain('merge');
  });

  it('starts over when the pid file is from a process that is gone', async () => {
    const { deps, runsRoot } = await capture();
    await courtMain(['--mock-models', '--limit', '1'], deps);
    const runDir = (await findLatestRunDir(runsRoot)) ?? '';
    await writeFile(join(runDir, COURT_PID_FILE), '999999999\n');
    await expect(courtMain(['--new', '--mock-models'], deps)).resolves.toBe(0);
    const latest = (await findLatestRunDir(runsRoot)) ?? '';
    expect((await readEvents(latest)).at(-1)?.agent).toBe('reporter');
  });

  it('refuses a real run without explicit configuration and leaves no trace', async () => {
    const { err, deps, runsRoot } = await capture();
    await expect(courtMain(['--new'], deps)).resolves.toBe(1);
    expect(err[0]).toContain('MODEL_PROVIDER must be set');
    expect(err[0]).toContain('TARGET_GH_REPO');
    await expect(findLatestRunDir(runsRoot)).resolves.toBeUndefined();
  });

  it('exits 1 when a case failed', async () => {
    const { deps } = await capture({
      run: () =>
        Promise.resolve({ status: 'finished', runId: 'r', totalCases: 2, done: 1, failed: 1 }),
    });
    await expect(courtMain([], deps)).resolves.toBe(1);
  });

  it('passes --min-hours and repeated --case to the night', async () => {
    let seen: unknown;
    const { deps } = await capture({
      run: (options) => {
        seen = options;
        return Promise.resolve({ status: 'already_finished', runId: 'r' });
      },
    });
    await courtMain(['--new', '--min-hours', '6.5', '--case', 'A', '--case', 'B'], deps);
    expect(seen).toMatchObject({ fresh: true, minHours: 6.5, cases: ['A', 'B'] });
  });

  it.each([[['--case', 'A']], [['--new', '--min-hours', '0']], [['--min-hours', 'six']]])(
    'rejects %j',
    async (args) => {
      const { deps } = await capture();
      await expect(courtMain(args, deps)).resolves.toBe(2);
    },
  );

  it('shows usage for --help', async () => {
    const { out, deps } = await capture();
    await expect(courtMain(['--help'], deps)).resolves.toBe(0);
    expect(out).toEqual([COURT_USAGE]);
  });

  it.each([[['--bogus']], [['--limit', '0']], [['--concurrency', 'many']]])(
    'rejects bad arguments %j with usage',
    async (args) => {
      const { err, deps } = await capture();
      await expect(courtMain(args, deps)).resolves.toBe(2);
      expect(err.join('\n')).toContain('Usage: npm run court');
    },
  );
});
