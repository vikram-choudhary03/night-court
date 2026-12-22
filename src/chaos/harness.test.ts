import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  appendGithubLog,
  readGithubLog,
  createMockRunPorts,
  mockGithubLog,
  MOCK_DOCKET,
} from '../court/index.js';
import { killPoint, pullThePlug, readRun, seeded, summaryTable, verdictOf } from './harness.js';
import { courtEnv, killAll, startCourt } from './process.js';

const repoDir = fileURLToPath(new URL('../..', import.meta.url));

describe('kill points', () => {
  it('are fixed by the seed and stay inside the run', () => {
    expect(seeded(7)()).toBe(seeded(7)());
    for (let seed = 1; seed <= 50; seed++) {
      const { afterEvents, extraMs } = killPoint(seed, 20, 10);
      expect(afterEvents).toBeGreaterThanOrEqual(1);
      expect(afterEvents).toBeLessThan(20);
      expect(extraMs).toBeLessThan(20);
    }
    expect(killPoint(1, 50, 10, 1)).not.toEqual(killPoint(1, 50, 10));
    expect(killPoint(1, 0, 0)).toEqual({ afterEvents: 1, extraMs: 0 });
  });
});

describe('summaryTable', () => {
  it('lists every seed and the failures', () => {
    const base = { point: { afterEvents: 3, extraMs: 4 }, eventsAtKill: 3, tries: 1 };
    const text = summaryTable([
      { seed: 1, ...base, midRun: true, problems: [] },
      { seed: 2, ...base, midRun: false, problems: ['boom'], dir: '/tmp/x' },
      { seed: 3, ...base, midRun: false, problems: [] },
    ]);
    expect(text).toContain('event 3 +4ms');
    expect(text).toContain('NOT PROVEN');
    expect(verdictOf({ seed: 3, ...base, midRun: false, problems: [] })).toBe('NOT PROVEN');
    expect(text).toContain('seed 2: boom (files: /tmp/x)');
    expect(text).toContain('1/3 seeds passed; 1/3 kills landed mid-run');
    expect(summaryTable([])).toContain('0/0 seeds passed');
  });
});

describe('pulling the plug on a real court process', () => {
  it('survives a kill -9 and finishes after a restart', { timeout: 120_000 }, async () => {
    const seen: number[] = [];
    const results = await pullThePlug({
      repoDir,
      seeds: [1],
      delayMs: 40,
      onResult: (r) => seen.push(r.seed),
    });
    expect(results).toMatchObject([{ seed: 1, midRun: true, problems: [] }]);
    expect(seen).toEqual([1]);
  });

  it(
    'FAILS when a finished step is done again, though the court log shows nothing',
    {
      timeout: 120_000,
    },
    async () => {
      const [result] = await pullThePlug({
        repoDir,
        seeds: [1],
        delayMs: 40,
        afterRestart: async (mockRoot) => {
          const { ports } = await createMockRunPorts(mockRoot);
          const [first] = MOCK_DOCKET;
          if (first)
            await ports
              .createAgents(
                async () => undefined,
                () => undefined,
              )
              .investigate(first);
        },
      });
      expect(result?.problems).toEqual(['work repeated: investigate case-MOCK1 called 2 times']);
      expect(result && verdictOf(result)).toBe('FAIL');
      await rm(result?.dir ?? '', { recursive: true, force: true });
    },
  );

  it('FAILS on a second pull request for a branch', { timeout: 120_000 }, async () => {
    const [result] = await pullThePlug({
      repoDir,
      seeds: [1],
      delayMs: 40,
      afterRestart: async (mockRoot) => {
        const path = mockGithubLog(mockRoot);
        const opened = (await readGithubLog(path)).find((e) => e.op === 'open');
        if (opened) await appendGithubLog(path, opened);
      },
    });
    expect(result?.problems).toEqual([expect.stringContaining('duplicate PR: ')]);
    expect(result && verdictOf(result)).toBe('FAIL');
    await rm(result?.dir ?? '', { recursive: true, force: true });
  });

  it('refuses to judge seeds when the unkilled run fails', { timeout: 60_000 }, async () => {
    const empty = await mkdtemp(join(tmpdir(), 'nc-plug-norepo-'));
    await expect(pullThePlug({ repoDir: empty, seeds: [1], delayMs: 0 })).rejects.toThrow(
      'the unkilled run failed: court exited',
    );
    await rm(empty, { recursive: true, force: true });
  });

  it('kills the whole process group', { timeout: 60_000 }, async () => {
    const court = startCourt({
      repoDir,
      args: ['--new', '--mock-models'],
      env: courtEnv('/nonexistent/nc-plug', 60_000),
    });
    court.kill();
    await expect(court.ended).resolves.toMatchObject({ signal: 'SIGKILL' });
    expect(court.running()).toBe(false);
    killAll();
  });

  it('reads an empty record before there is a run', async () => {
    const dir = '/nonexistent/nc-plug-none';
    await expect(readRun(dir)).resolves.toMatchObject({ events: [], github: [], calls: [] });
  });
});
