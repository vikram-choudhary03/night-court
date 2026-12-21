import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import {
  COURT_PID_FILE,
  FIXTURE_EVENTS_PATH,
  fixtureSource,
  liveSource,
  readEventsFile,
  type TailFn,
} from './source.js';

async function collect(events: AsyncIterable<CourtEvent>): Promise<CourtEvent[]> {
  const out: CourtEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nc-tui-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const line = (summary: string): string =>
  JSON.stringify({
    ts: '2026-12-21T22:00:00Z',
    runId: 'r',
    agent: 'system',
    type: 'handoff',
    summary,
  });

describe('readEventsFile', () => {
  it('reads every valid fixture event', async () => {
    const events = await collect(readEventsFile(FIXTURE_EVENTS_PATH));
    expect(events.length).toBeGreaterThan(50);
    expect(events[0]?.type).toBe('run.started');
    expect(events.at(-1)?.type).toBe('run.finished');
    const types = new Set(events.map((event) => event.type));
    for (const type of [
      'ruling',
      'fix.pr_opened',
      'verify.passed',
      'appeal',
      'cost',
      'run.crashed_detected',
      'step.resumed',
    ] as const) {
      expect(types).toContain(type);
    }
  });

  it('skips blank, truncated and invalid lines', async () => {
    const path = join(tempDir(), 'events.jsonl');
    writeFileSync(path, [line('one'), '', '{"ts":', '{"type":"nope"}', line('two')].join('\n'));
    const events = await collect(readEventsFile(path));
    expect(events.map((event) => event.summary)).toEqual(['one', 'two']);
  });

  it('stops when the signal aborts', async () => {
    const path = join(tempDir(), 'events.jsonl');
    writeFileSync(path, [line('one'), line('two')].join('\n'));
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const event of readEventsFile(path, abort.signal)) {
      seen.push(event.summary);
      abort.abort();
    }
    expect(seen).toEqual(['one']);
  });
});

describe('fixtureSource', () => {
  it('replays the committed fixture and is never alive', async () => {
    const source = fixtureSource();
    expect(source.label).toContain('events.jsonl');
    const events = await collect(source.events(new AbortController().signal));
    expect(events.length).toBeGreaterThan(50);
    await expect(source.isCourtAlive()).resolves.toBe(false);
  });

  it('paces events with a delay and stops early when aborted', async () => {
    const path = join(tempDir(), 'events.jsonl');
    writeFileSync(path, [line('one'), line('two'), line('three')].join('\n'));
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const event of fixtureSource(path, { delayMs: 1 }).events(abort.signal)) {
      seen.push(event.summary);
      if (seen.length === 2) abort.abort();
    }
    expect(seen).toEqual(['one', 'two']);
  });
});

describe('liveSource', () => {
  it('tails the run directory from the start with the caller signal', async () => {
    const calls: {
      runDir: string;
      fromStart: boolean | undefined;
      signal: AbortSignal | undefined;
    }[] = [];
    const tail: TailFn = async function* (runDir, options) {
      calls.push({ runDir, fromStart: options?.fromStart, signal: options?.signal });
      yield {
        ts: '2026-12-21T22:00:00Z',
        runId: 'r',
        agent: 'system',
        type: 'run.started',
        summary: '',
      };
    };
    const signal = new AbortController().signal;
    const source = liveSource('/runs/r', tail, () => Promise.resolve(true));
    expect(source.label).toBe('run /runs/r');
    expect(await collect(source.events(signal))).toHaveLength(1);
    expect(calls).toEqual([{ runDir: '/runs/r', fromStart: true, signal }]);
    await expect(source.isCourtAlive()).resolves.toBe(true);
  });

  it(`checks the ${COURT_PID_FILE} in the run directory by default`, async () => {
    const dir = tempDir();
    const tail: TailFn = async function* () {};
    const source = liveSource(dir, tail);
    await expect(source.isCourtAlive()).resolves.toBe(false);
    writeFileSync(join(dir, COURT_PID_FILE), String(process.pid));
    await expect(source.isCourtAlive()).resolves.toBe(true);
  });
});
