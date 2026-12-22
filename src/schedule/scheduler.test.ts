import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claimNight } from './omega.js';
import { runScheduler, tick, type SchedulerDeps } from './scheduler.js';
import { latestSlot, withinNightWindow } from './slot.js';

/** 22:00 IST on 2026-12-22. */
const SLOT = '2026-12-22T16:30:00.000Z';
const at = (iso: string) => () => new Date(iso);

async function realClaim(): Promise<SchedulerDeps['claim']> {
  const root = await mkdtemp(join(tmpdir(), 'nc-night-'));
  const paths = { runStore: join(root, 'runs.sqlite'), workDir: join(root, 'night') };
  return (slot, now) => claimNight(slot, now, paths);
}

function deps(extra: Partial<SchedulerDeps> = {}) {
  const logs: string[] = [];
  let launches = 0;
  const all: SchedulerDeps = {
    claim: () => Promise.resolve('claimed'),
    launch: () => {
      launches += 1;
      return Promise.resolve(0);
    },
    log: (m) => logs.push(m),
    now: at('2026-12-22T16:31:00Z'),
    ...extra,
  };
  return { all, logs, launches: () => launches };
}

describe('latestSlot', () => {
  it('is the last 22:00 Asia/Kolkata', () => {
    expect(latestSlot(new Date(SLOT)).toISOString()).toBe(SLOT);
    expect(latestSlot(new Date('2026-12-23T03:00:00Z')).toISOString()).toBe(SLOT);
    expect(latestSlot(new Date('2026-12-22T16:29:59Z')).toISOString()).toBe(
      '2026-12-21T16:30:00.000Z',
    );
  });

  it('gives the night until 04:00 IST to start', () => {
    const slot = new Date(SLOT);
    expect(withinNightWindow(new Date('2026-12-22T22:29:00Z'), slot)).toBe(true);
    expect(withinNightWindow(new Date('2026-12-22T22:30:00Z'), slot)).toBe(false);
  });
});

describe('tick with the omega run store', () => {
  it('fires once per night even when started twice at once, and again the next night', async () => {
    const d = deps({ claim: await realClaim() });
    const first = await Promise.all([tick(d.all), tick(d.all)]);
    expect(first.sort()).toEqual(['already_claimed', 'launched']);
    // A restart later the same night.
    await expect(tick({ ...d.all, now: at('2026-12-22T20:00:00Z') })).resolves.toBe(
      'already_claimed',
    );
    expect(d.launches()).toBe(1);
    await expect(tick({ ...d.all, now: at('2026-12-23T16:30:00Z') })).resolves.toBe('launched');
    expect(d.launches()).toBe(2);
  }, 60_000);
});

describe('tick', () => {
  it('does nothing outside the night window', async () => {
    const d = deps({ now: at('2026-12-22T10:00:00Z') });
    await expect(tick(d.all)).resolves.toBe('outside_window');
    expect(d.launches()).toBe(0);
  });

  it('reports a court that fails or throws', async () => {
    const failed = deps({ launch: () => Promise.resolve(1) });
    await expect(tick(failed.all)).resolves.toBe('launch_failed');
    const thrown = deps({ launch: () => Promise.reject(new Error('boom')) });
    await expect(tick(thrown.all)).resolves.toBe('launch_failed');
    expect(thrown.logs.at(-1)).toContain('boom');
  });
});

describe('runScheduler', () => {
  it('waits for the slot, retries a failed claim, and claims each night once', async () => {
    const times = [
      '2026-12-22T10:00:00Z',
      '2026-12-22T16:30:00Z',
      '2026-12-22T16:30:30Z',
      '2026-12-22T16:31:00Z',
    ];
    const stop = new AbortController();
    let step = 0;
    let claims = 0;
    const d = deps({
      now: () => new Date(times[Math.min(step, times.length - 1)] ?? SLOT),
      claim: () => {
        claims += 1;
        return claims === 1 ? Promise.reject(new Error('busy')) : Promise.resolve('claimed');
      },
      sleep: () => {
        step += 1;
        if (step === times.length) stop.abort();
        return Promise.resolve();
      },
    });
    await runScheduler(d.all, stop.signal);
    expect(claims).toBe(2);
    expect(d.launches()).toBe(1);
    expect(d.logs[0]).toContain('will retry: busy');
  });

  it('stops while asleep when the signal aborts', async () => {
    const stop = new AbortController();
    const d = deps({ now: at('2026-12-22T10:00:00Z') });
    const running = runScheduler(d.all, stop.signal);
    setTimeout(() => stop.abort(), 10);
    await expect(running).resolves.toBeUndefined();
  });
});
