import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CourtEvent, CourtEventSchema } from '../contracts/events.js';
import { assertPathSegment, resolveRunsRoot, resolveTimeZone, wallClock } from './config.js';
import { CostTally, tallyCosts } from './cost.js';
import { LineSplitter, readEvents } from './events-file.js';
import * as log from './index.js';

describe('config', () => {
  it('resolves the runs root from the environment or ./runs', () => {
    expect(resolveRunsRoot({})).toBe(resolve('runs'));
    expect(resolveRunsRoot({ NIGHT_COURT_RUNS_DIR: '  ' })).toBe(resolve('runs'));
    expect(resolveRunsRoot({ NIGHT_COURT_RUNS_DIR: '/tmp/court' })).toBe('/tmp/court');
  });

  it('resolves the time zone from the environment or IST', () => {
    expect(resolveTimeZone({})).toBe('Asia/Kolkata');
    expect(resolveTimeZone({ NIGHT_COURT_TZ: 'UTC' })).toBe('UTC');
    expect(() => resolveTimeZone({ NIGHT_COURT_TZ: 'Nowhere/Town' })).toThrow(RangeError);
  });

  it('formats wall-clock date and time in a zone', () => {
    const instant = new Date('2026-12-21T18:30:02.000Z');
    expect(wallClock(instant, 'Asia/Kolkata')).toEqual({ date: '2026-12-22', clock: '00:00:02' });
    expect(wallClock(instant, 'UTC')).toEqual({ date: '2026-12-21', clock: '18:30:02' });
  });

  it('accepts only safe path segments', () => {
    expect(assertPathSegment('run_2026.12-22', 'run id')).toBe('run_2026.12-22');
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', '-x', 'x'.repeat(129)]) {
      expect(() => assertPathSegment(bad, 'run id')).toThrow(/run id/);
    }
  });
});

const costEvent = (model: string, inputTokens: number, outputTokens: number): CourtEvent =>
  CourtEventSchema.parse({
    ts: '2026-12-21T16:30:00Z',
    runId: 'r',
    agent: 'judge',
    type: 'cost',
    summary: '',
    data: { model, inputTokens, outputTokens },
  });

describe('cost tally', () => {
  it('totals calls and tokens per model in first-seen order', () => {
    const totals = tallyCosts([costEvent('b', 10, 1), costEvent('a', 5, 2), costEvent('b', 1, 1)]);
    expect(totals).toEqual({
      calls: 3,
      inputTokens: 16,
      outputTokens: 4,
      byModel: [
        { model: 'b', calls: 2, inputTokens: 11, outputTokens: 2 },
        { model: 'a', calls: 1, inputTokens: 5, outputTokens: 2 },
      ],
    });
  });

  it('ignores events that are not valid cost events', () => {
    const tally = new CostTally();
    const ruling = { ...costEvent('m', 1, 1), type: 'ruling' as const };
    const broken = { ...costEvent('m', 1, 1), data: { model: 'm' } };
    expect(tally.addEvent(ruling)).toBe(false);
    expect(tally.addEvent(broken)).toBe(false);
    expect(tally.totals()).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0, byModel: [] });
  });

  it('returns copies, not live totals', () => {
    const tally = new CostTally();
    tally.add({ model: 'm', inputTokens: 1, outputTokens: 1 });
    const snapshot = tally.totals();
    tally.add({ model: 'm', inputTokens: 1, outputTokens: 1 });
    expect(snapshot.byModel[0]?.calls).toBe(1);
  });
});

describe('events file', () => {
  it('holds back an unterminated line until its newline arrives', () => {
    const splitter = new LineSplitter();
    expect(splitter.push(Buffer.from('a\nb'))).toEqual(['a']);
    expect(splitter.push(Buffer.from('c\n'))).toEqual(['bc']);
    splitter.push(Buffer.from('dropped'));
    splitter.reset();
    expect(splitter.push(Buffer.from('e\n'))).toEqual(['e']);
  });

  it('reads nothing from a run without an events file, and rethrows other errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nc-events-'));
    try {
      expect(await readEvents(dir)).toEqual([]);
      await mkdir(join(dir, 'events.jsonl'));
      await expect(readEvents(dir)).rejects.toThrow(/EISDIR/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('src/log public API', () => {
  it('exports the names other modules rely on', () => {
    expect(typeof log.tail).toBe('function');
    expect(typeof log.CourtLogger.open).toBe('function');
    expect(typeof log.renderMinutes).toBe('function');
    expect(typeof log.renderMinuteLine).toBe('function');
    expect(typeof log.writeMinutes).toBe('function');
    expect(typeof log.findLatestRunDir).toBe('function');
    expect(log.DEFAULT_TIME_ZONE).toBe('Asia/Kolkata');
  });
});
