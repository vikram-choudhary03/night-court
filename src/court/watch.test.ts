import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Case, CourtEvent } from '../contracts/index.js';
import { findRunDir } from '../log/index.js';
import { ModelsExhaustedError } from '../models/index.js';
import { buildRunView } from '../reporter/model.js';
import { CaseStore } from '../store/index.js';
import { bySeverity } from './docket.js';
import { MOCK_DOCKET } from './mockPorts.js';
import type { NightOptions } from './nightWorkflow.js';
import { readLatestRun } from './runs.js';
import { makeWorld, type World } from './testkit.js';
import { CourtKilled, type CourtPorts } from './types.js';
import { WATCH_INTERVAL_MS } from './watch.js';

const START = Date.parse('2026-12-23T16:30:00.000Z');

const NEW_ISSUE: Case = {
  ...(MOCK_DOCKET[0] as Case),
  id: 'case-MOCK9',
  sonarIssueKey: 'MOCK9',
  severity: 'BLOCKER',
};

/** A clock that only moves when the watch sleeps. */
function clock() {
  let time = START;
  const waits: number[] = [];
  return {
    waits,
    now: () => new Date(time),
    sleep: async (ms: number) => {
      waits.push(ms);
      time += ms;
    },
  };
}

/** Sonar answers each fresh look with the next list; the last one repeats. */
function polls(world: World, answers: readonly (readonly Case[] | Error)[]): void {
  let next = 0;
  world.tweak = (ports): CourtPorts => ({
    ...ports,
    docket: async (options) => {
      if (options?.fresh !== true) return ports.docket();
      const answer = answers[Math.min(next, answers.length - 1)] ?? [];
      next += 1;
      if (answer instanceof Error) throw answer;
      return [...answer];
    },
  });
}

const beats = (events: CourtEvent[]) =>
  events.filter((e) => e.type === 'heartbeat' && e.caseId === undefined);
const opened = (events: CourtEvent[]) =>
  events.filter((e) => e.type === 'case.opened').map((e) => e.caseId);
const view = (events: CourtEvent[]) => buildRunView({ events, cases: [], precedents: [] });

async function watch(
  world: World,
  time: ReturnType<typeof clock>,
  more: Partial<NightOptions> = {},
) {
  return world.night({ minHours: 1, now: time.now, sleep: time.sleep, ...more });
}

describe('keep-watch', () => {
  it('polls every 10 minutes until the hours are up, with a heartbeat each time', async () => {
    const world = await makeWorld();
    const time = clock();
    polls(world, [MOCK_DOCKET]);
    const result = await watch(world, time);

    expect(result).toMatchObject({ status: 'finished', totalCases: 3, failed: 0 });
    expect(time.waits).toEqual(Array(6).fill(WATCH_INTERVAL_MS));
    const events = await world.events();
    expect(beats(events)).toHaveLength(6);
    expect(events.findIndex((e) => e.type === 'run.finished')).toBeGreaterThan(
      events.findLastIndex((e) => e.type === 'heartbeat'),
    );
    // The morning report's duration covers the whole watch.
    expect(view(events).stats.durationSeconds).toBe(3600);
  });

  it('cuts the last wait short to end on time', async () => {
    const world = await makeWorld();
    const time = clock();
    polls(world, [MOCK_DOCKET]);
    await watch(world, time, { minHours: 0.25 });
    expect(time.waits).toEqual([WATCH_INTERVAL_MS, WATCH_INTERVAL_MS / 2]);
  });

  it('hears a new issue, and a reopened one as a new round', async () => {
    const world = await makeWorld();
    const [first, second, third] = MOCK_DOCKET as [Case, Case, Case];
    polls(world, [
      [...MOCK_DOCKET, NEW_ISSUE],
      [second, third, NEW_ISSUE],
      [first, second, third, NEW_ISSUE],
    ]);
    const result = await watch(world, clock());

    expect(result).toMatchObject({ totalCases: 5, failed: 0 });
    expect(opened(await world.events()).slice(3)).toEqual(['case-MOCK9', 'case-MOCK1-r2']);
  });

  it('survives a Sonar error and keeps watching', async () => {
    const world = await makeWorld();
    polls(world, [new Error('HTTP 502'), [...MOCK_DOCKET, NEW_ISSUE]]);
    await watch(world, clock());
    const events = await world.events();
    expect(beats(events)[0]?.data).toEqual({ error: 'HTTP 502' });
    expect(opened(events)).toContain('case-MOCK9');
  });

  it('only takes note at the first poll of a run that recorded no open issues', async () => {
    const world = await makeWorld();
    await world.night({ now: clock().now });
    const latest = await readLatestRun(join(world.root, 'runs'));
    const dir = (await findRunDir(join(world.root, 'runs'), latest?.runId ?? '')) ?? '';
    // As a run from before the watch left it: unfinished, and no open issues in run.started.
    const file = join(dir, 'events.jsonl');
    const old = (await readFile(file, 'utf8'))
      .split('\n')
      .filter((line) => !line.includes('"run.finished"'))
      .map((line) => line.replace(/,"openIssues":\[[^\]]*\]/, ''));
    await writeFile(file, old.join('\n'));
    polls(world, [[...MOCK_DOCKET, NEW_ISSUE]]);
    await watch(world, clock());
    expect(opened(await world.events())).toHaveLength(3);
  });

  it('does not run a failed case again after each poll', async () => {
    const world = await makeWorld();
    let attempts = 0;
    polls(world, [MOCK_DOCKET]);
    const faked = world.tweak;
    world.tweak = (ports) => ({
      ...faked(ports),
      fix: () => {
        attempts += 1;
        return Promise.reject(new Error('fixer broke'));
      },
    });
    await expect(watch(world, clock())).resolves.toMatchObject({ failed: 1 });
    expect(attempts).toBe(1);
  });

  it('hears a case again once its models are back', async () => {
    const world = await makeWorld();
    const time = clock();
    polls(world, [MOCK_DOCKET]);
    const faked = world.tweak;
    let attempts = 0;
    world.tweak = (ports) => {
      const next = faked(ports);
      return {
        ...next,
        createAgents: (log, onMoreEvidence, availability) => {
          const agents = next.createAgents(log, onMoreEvidence, availability);
          return {
            ...agents,
            judge: (...args) => {
              attempts += 1;
              return attempts === 1
                ? Promise.reject(new ModelsExhaustedError(START + 15 * 60_000, 'spent'))
                : agents.judge(...args);
            },
          };
        },
      };
    };
    await expect(watch(world, time)).resolves.toMatchObject({ totalCases: 3, failed: 0 });
    const events = await world.events();
    const failed = events.find((e) => e.data?.['retryAt'] !== undefined);
    expect(failed).toMatchObject({ data: { status: 'needs_human' } });
    expect(events.filter((e) => e.type === 'ruling')).toHaveLength(3);
    // Not before the models are back: the first poll is at 10 minutes, the second at 20.
    expect(attempts).toBe(4);
  });

  it('still hears an issue whose case was only half stored when the court died', async () => {
    const world = await makeWorld();
    world.tweak = (ports) => ({
      ...ports,
      docket: async (options) => {
        if (options?.fresh !== true) return ports.docket();
        const run = await readLatestRun(join(world.root, 'runs'));
        const cases = new CaseStore({ rootDir: join(world.root, 'state', 'store') });
        // The case file was written, its checkpoint was not.
        if (!(await cases.loadCase(run?.runId ?? '', NEW_ISSUE.id))) {
          await cases.saveCase(run?.runId ?? '', NEW_ISSUE);
        }
        return [...MOCK_DOCKET, NEW_ISSUE];
      },
    });
    await watch(world, clock());
    expect(opened(await world.events())).toContain(NEW_ISSUE.id);
  });

  it('keeps the original start time when resumed after a crash', async () => {
    const world = await makeWorld();
    const time = clock();
    polls(world, [[...MOCK_DOCKET, NEW_ISSUE]]);
    const sleepThenDie = async (ms: number) => {
      await time.sleep(ms);
      if (time.waits.length === 3) throw new CourtKilled();
    };
    await expect(watch(world, time, { sleep: sleepThenDie })).rejects.toThrow(CourtKilled);

    // Resumed without the flag: the run still ends one hour after it first started.
    await watch(world, time, { minHours: undefined });
    expect(time.now().getTime() - START).toBe(3_600_000);
    const events = await world.events();
    expect(opened(events).filter((id) => id === 'case-MOCK9')).toHaveLength(1);
    expect(opened(events)).toHaveLength(4);
    const manifest = await readLatestRun(join(world.root, 'runs'));
    expect(manifest).toMatchObject({ minHours: 1, createdAt: new Date(START).toISOString() });
  });

  it('flags a merged fix whose issue stays open, after one poll of grace', async () => {
    const world = await makeWorld();
    polls(world, [MOCK_DOCKET]);
    await watch(world, clock());
    const events = await world.events();
    const rechecks = events.filter((e) => e.type === 'heartbeat' && e.caseId !== undefined);
    expect(rechecks).toHaveLength(1);
    expect(rechecks[0]).toMatchObject({ caseId: 'case-MOCK2', data: { recheck: 'failed' } });
    expect(events.indexOf(rechecks[0] as CourtEvent)).toBeGreaterThan(
      events.indexOf(beats(events)[0] as CourtEvent),
    );
    expect(view(events).cases.find((c) => c.id === 'case-MOCK2')?.outcome).toBe('needs_human');
  });

  it('counts the fix as holding once the issue is gone', async () => {
    const world = await makeWorld();
    const [first, second, third] = MOCK_DOCKET as [Case, Case, Case];
    polls(world, [MOCK_DOCKET, MOCK_DOCKET, [first, third]]);
    await watch(world, clock());
    const events = await world.events();
    expect(
      events.flatMap((e) => (e.type === 'heartbeat' && e.caseId ? [e.data?.['recheck']] : [])),
    ).toEqual(['failed', 'ok']);
    expect(view(events).cases.find((c) => c.id === `${second.id}`)?.outcome).toBe('fixed');
  });
});

describe('docket order and chosen cases', () => {
  const at = (id: string, severity: Case['severity']): Case => ({
    ...(MOCK_DOCKET[0] as Case),
    id: `case-${id}`,
    sonarIssueKey: id,
    severity,
  });
  const mixed = [
    at('L', 'LOW'),
    at('M1', 'MEDIUM'),
    at('B', 'BLOCKER'),
    at('H', 'HIGH'),
    at('M2', 'MEDIUM'),
  ];
  const docket = (world: World) => {
    world.tweak = (ports) => ({ ...ports, docket: () => Promise.resolve(mixed) });
  };

  it('sorts by severity and keeps the order within one', () => {
    expect(bySeverity(mixed).map((c) => c.sonarIssueKey)).toEqual(['B', 'H', 'M1', 'M2', 'L']);
  });

  it('applies the limit after ordering', async () => {
    const world = await makeWorld();
    docket(world);
    await world.night({ limit: 2 });
    expect(opened(await world.events())).toEqual(['case-B', 'case-H']);
  });

  it('hears only the chosen cases, again if asked again', async () => {
    const world = await makeWorld();
    docket(world);
    await world.night({ cases: ['L', 'B'] });
    expect(opened(await world.events())).toEqual(['case-B', 'case-L']);
    await world.night({ cases: ['L'], fresh: true });
    expect(opened(await world.events())).toEqual(['case-L']);
  });

  it('refuses a key that is not open and leaves no run behind', async () => {
    const world = await makeWorld();
    docket(world);
    await expect(world.night({ cases: ['B', 'nope'] })).rejects.toThrow('nope');
    await expect(readLatestRun(join(world.root, 'runs'))).resolves.toBeUndefined();
  });
});
