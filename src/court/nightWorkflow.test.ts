import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CaseStep, CourtEvent } from '../contracts/index.js';
import { findRunDir } from '../log/index.js';
import { CaseStore } from '../store/index.js';
import { COURT_PID_FILE } from '../tui/source.js';
import { readLatestRun } from './runs.js';
import { killAt, makeWorld, type World } from './testkit.js';
import { CourtKilled } from './types.js';

const count = (events: CourtEvent[], type: CourtEvent['type']): number =>
  events.filter((e) => e.type === type).length;

/** Each "once" thing appears once, however often the court was killed. */
async function expectCleanRun(world: World): Promise<void> {
  const events = await world.events();
  const completed = events
    .filter((e) => e.type === 'step.completed')
    .map((e) => `${e.caseId}|${e.step}|${e.agent}`);
  expect(completed).toEqual([...new Set(completed)]);
  expect(count(events, 'run.started')).toBe(1);
  expect(count(events, 'run.finished')).toBe(1);
  expect(count(events, 'case.opened')).toBe(3);
  expect(count(events, 'ruling')).toBe(3);
  expect(count(events, 'fix.pr_opened')).toBe(1);
  expect(count(events, 'verify.passed')).toBe(1);
  expect(world.outside.prs.size).toBe(1);
  expect(world.outside.merges).toHaveLength(1);
  await expect(world.precedents().list()).resolves.toHaveLength(3);
}

describe('night workflow', () => {
  it('runs a three-case night with every external call faked', async () => {
    const world = await makeWorld();
    const result = await world.night();
    expect(result).toMatchObject({ status: 'finished', totalCases: 3, done: 3, failed: 0 });
    await expectCleanRun(world);

    const events = await world.events();
    expect(events.find((e) => e.type === 'run.started')?.data).toEqual({
      totalCases: 3,
      openIssues: ['MOCK1', 'MOCK2', 'MOCK3'],
    });
    expect(events.find((e) => e.type === 'case.opened')?.data?.['rule']).toBe('python:S4790');
    expect(events.find((e) => e.type === 'ruling')?.data).toMatchObject({
      rule: 'python:S4790',
      verdict: 'SAFE',
      confidence: 0.9,
      pattern: 'md5-cache-key',
      citedPrecedents: [],
    });
    expect(events.find((e) => e.type === 'fix.pr_opened')?.data?.['prNumber']).toBeTypeOf('number');
  });

  it('queues SAFE and UNSURE cases for a human and marks only the fixed one fixed', async () => {
    const world = await makeWorld();
    await world.night();
    const runId = (await readLatestRun(join(world.root, 'runs')))?.runId ?? '';
    const cases = new CaseStore({ rootDir: join(world.root, 'state', 'store') });
    const statuses = await Promise.all(
      ['case-MOCK1', 'case-MOCK2', 'case-MOCK3'].map(
        async (id) => (await cases.loadCase(runId, id))?.status,
      ),
    );
    expect(statuses).toEqual(['needs_human', 'fixed', 'needs_human']);
  });

  const boundaries: [number, CaseStep][] = [
    [1, 'intake'],
    [1, 'investigate'],
    [1, 'argue'],
    [1, 'judge'],
    [2, 'intake'],
    [2, 'investigate'],
    [2, 'argue'],
    [2, 'judge'],
    [2, 'fix'],
    [2, 'verify'],
    [3, 'judge'],
  ];
  const kills = boundaries.flatMap(([n, step]) =>
    (['effect', 'checkpoint'] as const).map((phase) => ({ n, step, phase })),
  );

  it.each(kills)('resumes after a kill at case $n $step ($phase)', async ({ n, step, phase }) => {
    const world = await makeWorld();
    await expect(world.night({ boundary: killAt(n, step, phase) })).rejects.toThrow(CourtKilled);
    expect(count(await world.events(), 'run.finished')).toBe(0);

    const result = await world.night();
    expect(result).toMatchObject({ status: 'finished', totalCases: 3, done: 3, failed: 0 });
    await expectCleanRun(world);
    const events = await world.events();
    expect(count(events, 'run.crashed_detected')).toBe(1);
    // A case that had ended needs no resume; every other interrupted one announces it.
    const ended = phase === 'checkpoint' && (step === 'verify' || (step === 'judge' && n !== 2));
    expect(count(events, 'step.resumed')).toBe(ended ? 0 : 1);
    expect(world.outside.docketCalls).toBe(1);
  });

  it('survives being killed again and again', async () => {
    const world = await makeWorld();
    for (const step of ['investigate', 'fix', 'verify'] as const) {
      await expect(world.night({ boundary: killAt(2, step, 'effect') })).rejects.toThrow();
    }
    await world.night();
    await expectCleanRun(world);
    expect(count(await world.events(), 'run.crashed_detected')).toBe(3);
  });

  it('rebuilds the docket when stopped before run.started', async () => {
    const world = await makeWorld();
    world.tweak = (ports) => ({ ...ports, docket: () => Promise.reject(new Error('503')) });
    await expect(world.night()).rejects.toThrow('503');
    world.tweak = (ports) => ports;
    await expect(world.night()).resolves.toMatchObject({ status: 'finished', totalCases: 3 });
    await expectCleanRun(world);
  });

  it('does not let one failing case end the night', async () => {
    const world = await makeWorld();
    world.tweak = (ports) => ({
      ...ports,
      fix: () => Promise.reject(new Error('fixer exploded')),
    });
    await expect(world.night()).resolves.toMatchObject({ status: 'finished', done: 2, failed: 1 });
    const events = await world.events();
    const failure = events.find((e) => e.data?.['error'] !== undefined);
    expect(failure).toMatchObject({ caseId: 'case-MOCK2', data: { status: 'needs_human' } });
    expect(count(events, 'ruling')).toBe(3);
  });

  it('ends a hung jury when the pull request issues cannot be listed', async () => {
    const world = await makeWorld();
    world.tweak = (ports) => ({
      ...ports,
      verifier: {
        ...ports.verifier,
        sonar: {
          prGateStatus: () => Promise.resolve('ERROR'),
          listPrIssues: () => Promise.reject(new Error('sonar is down')),
        },
      },
    });
    await expect(world.night()).resolves.toMatchObject({ failed: 0 });
    const events = await world.events();
    expect(events.find((e) => e.type === 'hung_jury')?.data?.['reason']).toBe('sonar is down');
    expect(world.outside.merges).toHaveLength(0);
  });

  it('appeals a failed gate at most twice, also across a crash', async () => {
    const world = await makeWorld();
    let kills = 0;
    world.tweak = (ports) => ({
      ...ports,
      verifier: {
        ...ports.verifier,
        sonar: {
          prGateStatus: () => Promise.resolve('ERROR'),
          listPrIssues: () => Promise.resolve([]),
        },
      },
      fix: async (input, context) => {
        const result = await ports.fix(input, context);
        if (input.attempt === 2 && kills === 0) {
          kills += 1;
          throw new CourtKilled();
        }
        return result;
      },
    });
    await expect(world.night()).rejects.toThrow(CourtKilled);
    await world.night();
    const events = await world.events();
    expect(count(events, 'appeal')).toBe(2);
    expect(count(events, 'hung_jury')).toBe(1);
    expect(world.outside.merges).toHaveLength(0);
  });

  it('does nothing when the latest run already finished', async () => {
    const world = await makeWorld();
    await world.night();
    const before = await world.events();
    await expect(world.night()).resolves.toMatchObject({ status: 'already_finished' });
    expect(await world.events()).toEqual(before);
  });

  it('starts a fresh run that skips cases already ruled or done', async () => {
    const world = await makeWorld();
    await world.night();
    const result = await world.night({ fresh: true });
    expect(result).toMatchObject({ status: 'finished', totalCases: 0 });
    expect(world.outside.fixCalls).toBe(1);
  });

  it('skips a case an earlier run finished even without a precedent for it', async () => {
    const world = await makeWorld();
    await world.night();
    world.tweak = (ports) => ({
      ...ports,
      precedents: {
        findSimilar: () => Promise.resolve([]),
        record: (ruling, subject) => ports.precedents.record(ruling, subject),
        ruledCaseIds: () => Promise.resolve(new Set<string>()),
      },
    });
    await expect(world.night({ fresh: true })).resolves.toMatchObject({ totalCases: 0 });
  });

  it('puts at most --limit cases on the docket and can hear several at once', async () => {
    const world = await makeWorld();
    await expect(world.night({ limit: 2, concurrency: 2 })).resolves.toMatchObject({
      totalCases: 2,
      done: 2,
    });
  });

  it('writes court.pid while running and removes it after', async () => {
    const world = await makeWorld();
    const runsRoot = join(world.root, 'runs');
    const pidPath = async () => {
      const runId = (await readLatestRun(runsRoot))?.runId ?? '';
      return join((await findRunDir(runsRoot, runId)) ?? '', COURT_PID_FILE);
    };
    let seen = '';
    let second: unknown;
    await world.night({
      boundary: async () => {
        if (seen !== '') return;
        seen = await readFile(await pidPath(), 'utf8');
        second = await world.night().catch((error: unknown) => error);
      },
    });
    expect(seen.trim()).toBe(String(process.pid));
    expect(second).toMatchObject({ name: 'CourtBusyError' });
    await expect(readFile(await pidPath(), 'utf8')).rejects.toThrow();
  });

  it('refuses to resume a real run with mock models', async () => {
    const world = await makeWorld();
    await expect(
      world.night({ mock: false, boundary: killAt(1, 'intake', 'effect') }),
    ).rejects.toThrow(CourtKilled);
    await expect(world.night({ mock: true })).rejects.toThrow('is real');
  });

  it('does not let a fresh mock run orphan an unfinished real run', async () => {
    const world = await makeWorld();
    await expect(
      world.night({ mock: false, boundary: killAt(1, 'intake', 'effect') }),
    ).rejects.toThrow(CourtKilled);
    const real = await readLatestRun(join(world.root, 'runs'));
    await expect(world.night({ mock: true, fresh: true })).rejects.toThrow('is unfinished');
    expect(await readLatestRun(join(world.root, 'runs'))).toEqual(real);
  });

  it('does not repeat an investigation whose report was saved before the kill', async () => {
    const world = await makeWorld();
    const asked = countInvestigations(world);
    await expect(world.night({ boundary: killAt(1, 'investigate', 'effect') })).rejects.toThrow(
      CourtKilled,
    );
    await world.night();
    expect(asked.filter((id) => id === 'case-MOCK1')).toHaveLength(1);
  });

  it('does not hear a failed case again on resume and still counts it', async () => {
    const world = await makeWorld();
    const asked = countInvestigations(world, 'case-MOCK1');
    await expect(world.night({ boundary: killAt(2, 'argue', 'checkpoint') })).rejects.toThrow(
      CourtKilled,
    );
    await expect(world.night()).resolves.toMatchObject({ totalCases: 3, done: 2, failed: 1 });
    expect(asked.filter((id) => id === 'case-MOCK1')).toHaveLength(1);
    const events = await world.events();
    expect(events.find((e) => e.type === 'run.finished')?.data).toMatchObject({ failed: 1 });
  });
});

/** The case of every investigator call from now on; the call for `failing` throws. */
function countInvestigations(world: World, failing?: string): string[] {
  const asked: string[] = [];
  world.tweak = (ports) => ({
    ...ports,
    createAgents: (log, onMoreEvidence) => {
      const agents = ports.createAgents(log, onMoreEvidence);
      return {
        ...agents,
        investigate: (courtCase) => {
          asked.push(courtCase.id);
          if (courtCase.id === failing) return Promise.reject(new Error('model down'));
          return agents.investigate(courtCase);
        },
      };
    },
  });
  return asked;
}
