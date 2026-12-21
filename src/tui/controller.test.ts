import { describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import { IDLE_ADJOURN_MS, createWatch, replayAll, type Schedule } from './controller.js';
import { fixtureSource, type CourtEventSource } from './source.js';
import { isAdjourned, type ViewState } from './state.js';

const event = (type: CourtEvent['type'], summary = ''): CourtEvent => ({
  ts: '2026-12-21T22:00:00Z',
  runId: 'r',
  agent: 'system',
  type,
  summary,
});

/** A source fed by hand, so a test decides when each event arrives. */
function manualSource(alive: { value: boolean }) {
  const queue: CourtEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const source: CourtEventSource = {
    label: 'manual',
    async *events(signal) {
      while (!signal.aborted) {
        const next = queue.shift();
        if (next) {
          yield next;
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }
    },
    isCourtAlive: () => Promise.resolve(alive.value),
  };
  return {
    source,
    push(next: CourtEvent) {
      queue.push(next);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeSchedule() {
  const scheduled: { ms: number; stopped: boolean }[] = [];
  const schedule: Schedule = (_fn, ms) => {
    const entry = { ms, stopped: false };
    scheduled.push(entry);
    return () => {
      entry.stopped = true;
    };
  };
  return { schedule, scheduled };
}

describe('createWatch', () => {
  it('renders the initial state and every event, then stops its timer on abort', async () => {
    const alive = { value: true };
    const feed = manualSource(alive);
    const renders: ViewState[] = [];
    const { schedule, scheduled } = fakeSchedule();
    const watch = createWatch({
      source: feed.source,
      render: (s) => renders.push(s),
      schedule,
      checkEveryMs: 500,
    });
    const abort = new AbortController();
    const running = watch.run(abort.signal);
    feed.push(event('run.started'));
    await flush();
    expect(renders).toHaveLength(2);
    expect(watch.state().eventCount).toBe(1);
    expect(scheduled).toEqual([{ ms: 500, stopped: false }]);
    abort.abort();
    await expect(running).resolves.toBe(watch.state());
    expect(scheduled[0]?.stopped).toBe(true);
  });

  it('adjourns only after 30 s of silence with the court process gone', async () => {
    const alive = { value: true };
    const feed = manualSource(alive);
    let now = 0;
    const watch = createWatch({
      source: feed.source,
      render: () => undefined,
      now: () => now,
      schedule: fakeSchedule().schedule,
    });
    const abort = new AbortController();
    const running = watch.run(abort.signal);
    feed.push(event('run.started'));
    await flush();

    now = IDLE_ADJOURN_MS - 1;
    alive.value = false;
    await watch.checkIdle();
    expect(isAdjourned(watch.state())).toBe(false);

    now = IDLE_ADJOURN_MS;
    alive.value = true;
    await watch.checkIdle();
    expect(isAdjourned(watch.state())).toBe(false);

    alive.value = false;
    await watch.checkIdle();
    expect(watch.state().banner?.text).toBe('Court adjourned (process stopped)');
    const adjourned = watch.state();
    await watch.checkIdle();
    expect(watch.state()).toBe(adjourned);

    feed.push(event('handoff'));
    await flush();
    expect(isAdjourned(watch.state())).toBe(false);
    abort.abort();
    await running;
  });

  it('never adjourns a finished run', async () => {
    const feed = manualSource({ value: false });
    let now = 0;
    const watch = createWatch({
      source: feed.source,
      render: () => undefined,
      now: () => now,
      schedule: fakeSchedule().schedule,
    });
    const abort = new AbortController();
    const running = watch.run(abort.signal);
    feed.push(event('run.finished', 'done'));
    feed.end();
    await flush();
    now = 10 * IDLE_ADJOURN_MS;
    await watch.checkIdle();
    expect(watch.state().banner?.text).toBe('done');
    abort.abort();
    await running;
  });

  it('keeps showing an ended source until aborted, with a real timer', async () => {
    const watch = createWatch({
      source: fixtureSource(),
      render: () => undefined,
      checkEveryMs: 5,
    });
    const abort = new AbortController();
    const running = watch.run(abort.signal);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(watch.state().finished).toBe(true);
    abort.abort();
    await expect(running).resolves.toMatchObject({ finished: true });
  });

  it('returns at once when already aborted', async () => {
    const abort = new AbortController();
    abort.abort();
    const watch = createWatch({
      source: fixtureSource(),
      render: () => undefined,
      schedule: fakeSchedule().schedule,
    });
    const state = await watch.run(abort.signal);
    expect(state.eventCount).toBeLessThanOrEqual(1);
  });
});

describe('replayAll', () => {
  it('folds a whole source', async () => {
    const state = await replayAll(fixtureSource());
    expect(state.finished).toBe(true);
    expect(state.docket).toHaveLength(5);
  });
});
