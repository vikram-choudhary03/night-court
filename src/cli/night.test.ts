import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeLatestRun } from '../court/runs.js';
import { CourtLogger } from '../log/index.js';
import { courtMain } from './court.js';
import { NIGHT_USAGE, nightMain, type NightCliDeps } from './night.js';

async function capture(extra: NightCliDeps = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nc-night-cli-'));
  const out: string[] = [];
  const err: string[] = [];
  const calls: (readonly string[])[] = [];
  const runsRoot = join(root, 'runs');
  const deps: NightCliDeps = {
    env: {},
    rootDir: root,
    runsRoot,
    now: () => new Date('2026-12-22T17:00:00Z'),
    claim: () => Promise.resolve('claimed'),
    court: (args) => {
      calls.push(args);
      return Promise.resolve(0);
    },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...extra,
  };
  return { deps, out, err, calls, root, runsRoot };
}

describe('npm run night', () => {
  it('runs the mock court once per night, however often it is started', async () => {
    const { deps, out, root, runsRoot } = await capture();
    let courts = 0;
    const real: NightCliDeps = {
      ...deps,
      claim: undefined,
      court: (args) => {
        courts += 1;
        return courtMain(args, { env: {}, runsRoot, mockRoot: join(root, 'mock'), out: () => {} });
      },
    };
    const args = ['--once', '--mock-models', '--limit', '1'];
    await expect(nightMain(args, real)).resolves.toBe(0);
    await expect(nightMain(args, real)).resolves.toBe(0);
    expect(courts).toBe(1);
    expect(out.at(-1)).toBe('night check: already_claimed');
  }, 60_000);

  it('finishes an unfinished run of the same kind before starting a new one', async () => {
    const { deps, calls, runsRoot } = await capture();
    await writeLatestRun(runsRoot, {
      runId: 'court-old',
      mock: false,
      createdAt: '2026-12-21T16:30:00Z',
    });
    const finishing: NightCliDeps = {
      ...deps,
      court: async (args) => {
        calls.push(args);
        if (!args.includes('--new')) {
          const logger = await CourtLogger.open({ runId: 'court-old', runsRoot });
          await logger.log({ agent: 'bailiff', type: 'run.finished', summary: 'done' });
        }
        return 0;
      },
    };
    await expect(nightMain(['--once', '--concurrency', '2'], finishing)).resolves.toBe(0);
    expect(calls).toEqual([
      ['--concurrency', '2'],
      ['--new', '--concurrency', '2'],
    ]);
    calls.length = 0;
    await nightMain(['--once', '--mock-models'], deps);
    expect(calls).toEqual([['--new', '--mock-models']]);
  });

  it('starts no new run while the earlier one stays unfinished', async () => {
    const { deps, calls, runsRoot } = await capture();
    await writeLatestRun(runsRoot, {
      runId: 'court-old',
      mock: false,
      createdAt: '2026-12-21T16:30:00Z',
    });
    await expect(nightMain(['--once'], deps)).resolves.toBe(1);
    expect(calls).toEqual([[]]);
  });

  it('exits 1 when the court or the claim fails', async () => {
    const court = await capture({ court: () => Promise.resolve(1) });
    await expect(nightMain(['--once'], court.deps)).resolves.toBe(1);
    const claim = await capture({ claim: () => Promise.reject(new Error('no store')) });
    await expect(nightMain(['--once'], claim.deps)).resolves.toBe(1);
    expect(claim.err[0]).toContain('no store');
  });

  it('stays until stopped without --once', async () => {
    const stop = new AbortController();
    const { deps, calls } = await capture({
      signal: stop.signal,
      sleep: () => {
        stop.abort();
        return Promise.resolve();
      },
    });
    await expect(nightMain([], deps)).resolves.toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('prints usage and refuses bad arguments', async () => {
    const { deps, out, err } = await capture();
    await expect(nightMain(['--help'], deps)).resolves.toBe(0);
    expect(out[0]).toBe(NIGHT_USAGE);
    await expect(nightMain(['--limit', '0'], deps)).resolves.toBe(2);
    await expect(nightMain(['--nope'], deps)).resolves.toBe(2);
    expect(err[0]).toContain('--limit must be a positive integer');
  });
});
