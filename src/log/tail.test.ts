import { appendFile, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type CourtEvent, CourtEventSchema } from '../contracts/events.js';
import { tail } from './tail.js';

const POLL_MS = 5;

function line(summary: string): string {
  const event = CourtEventSchema.parse({
    ts: '2026-12-21T16:30:00.000Z',
    runId: 'run-1',
    agent: 'clerk',
    type: 'step.completed',
    summary,
  });
  return `${JSON.stringify(event)}\n`;
}

/** Pulls events one at a time from a tail, failing instead of hanging if none arrives. */
class Reader {
  readonly controller = new AbortController();
  private readonly iterator: AsyncIterator<CourtEvent>;
  /** A next() started by expectQuiet is reused so no event is lost. */
  private pendingNext: Promise<IteratorResult<CourtEvent>> | undefined;

  constructor(runDir: string, fromStart?: boolean) {
    this.iterator = tail(runDir, { signal: this.controller.signal, pollMs: POLL_MS, fromStart })[
      Symbol.asyncIterator
    ]();
  }

  async next(): Promise<string> {
    const result = await this.race(this.iterator.next());
    if (result === 'timeout' || result.done === true)
      throw new Error(`no event (${String(result)})`);
    return result.value.summary;
  }

  /** Asserts that no event arrives within a few polls. */
  async expectQuiet(): Promise<void> {
    const pending = this.iterator.next();
    const outcome = await Promise.race([pending, wait(POLL_MS * 10).then(() => 'quiet' as const)]);
    expect(outcome).toBe('quiet');
    this.pendingNext = pending;
  }

  async nextAfterQuiet(): Promise<string> {
    const pending = this.pendingNext ?? this.iterator.next();
    this.pendingNext = undefined;
    const result = await this.race(pending);
    if (result === 'timeout' || result.done === true) throw new Error('no event after quiet');
    return result.value.summary;
  }

  private race<T>(promise: Promise<T>): Promise<T | 'timeout'> {
    return Promise.race([promise, wait(2000).then(() => 'timeout' as const)]);
  }

  async stop(): Promise<IteratorResult<CourtEvent>> {
    this.controller.abort();
    return (await this.pendingNext) ?? (await this.iterator.next());
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('tail', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nc-tail-'));
    file = join(dir, 'events.jsonl');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads existing events from the start, then picks up appended lines', async () => {
    await writeFile(file, line('one') + line('two'));
    const reader = new Reader(dir);
    expect(await reader.next()).toBe('one');
    expect(await reader.next()).toBe('two');
    await appendFile(file, line('three'));
    expect(await reader.next()).toBe('three');
    expect(await reader.stop()).toEqual({ done: true, value: undefined });
  });

  it('holds back a partial last line until its newline arrives', async () => {
    const full = line('complete later');
    await writeFile(file, line('first') + full.slice(0, 25));
    const reader = new Reader(dir);
    expect(await reader.next()).toBe('first');
    await reader.expectQuiet();
    await appendFile(file, full.slice(25));
    expect(await reader.nextAfterQuiet()).toBe('complete later');
    await reader.stop();
  });

  it('skips a truncated or invalid line safely', async () => {
    await writeFile(file, `${line('ok').slice(0, 30)}\n{"not":"an event"}\n\n${line('after')}`);
    const reader = new Reader(dir);
    expect(await reader.next()).toBe('after');
    await reader.stop();
  });

  it('reassembles a multi-byte character split across writes', async () => {
    const full = Buffer.from(line('⚖️ ruling'));
    const cut = full.indexOf(0xe2) + 1;
    await writeFile(file, full.subarray(0, cut));
    const reader = new Reader(dir);
    await reader.expectQuiet();
    await appendFile(file, full.subarray(cut));
    expect(await reader.nextAfterQuiet()).toBe('⚖️ ruling');
    await reader.stop();
  });

  it('waits for the events file to appear', async () => {
    const reader = new Reader(dir);
    await reader.expectQuiet();
    await writeFile(file, line('created'));
    expect(await reader.nextAfterQuiet()).toBe('created');
    await reader.stop();
  });

  it('starts with the next event when fromStart is false', async () => {
    const pending = line('in flight');
    await writeFile(file, line('old') + pending.slice(0, 10));
    const reader = new Reader(dir, false);
    await reader.expectQuiet();
    await appendFile(file, pending.slice(10) + line('new'));
    expect(await reader.nextAfterQuiet()).toBe('in flight');
    expect(await reader.next()).toBe('new');
    await reader.stop();
  });

  it('starts at the end of an existing file whose only line is unfinished', async () => {
    await writeFile(file, 'x'.repeat(70 * 1024));
    const reader = new Reader(dir, false);
    await reader.expectQuiet();
    await appendFile(file, `\n${line('next')}`);
    expect(await reader.nextAfterQuiet()).toBe('next');
    await reader.stop();
  });

  it('starts at offset 0 for a missing file when fromStart is false', async () => {
    const reader = new Reader(dir, false);
    await reader.expectQuiet();
    await writeFile(file, line('first'));
    expect(await reader.nextAfterQuiet()).toBe('first');
    await reader.stop();
  });

  it('starts over when the file is truncated', async () => {
    await writeFile(file, line('before'));
    const reader = new Reader(dir);
    expect(await reader.next()).toBe('before');
    await truncate(file, 0);
    await wait(POLL_MS * 4);
    await appendFile(file, line('after'));
    expect(await reader.next()).toBe('after');
    await reader.stop();
  });

  it('reads files larger than one chunk', async () => {
    const lines = Array.from({ length: 600 }, (_, index) => line(`event ${index}`));
    await writeFile(file, lines.join(''));
    const seen: string[] = [];
    const controller = new AbortController();
    for await (const event of tail(dir, { signal: controller.signal, pollMs: POLL_MS })) {
      seen.push(event.summary);
      if (seen.length === 600) controller.abort();
    }
    expect(seen.at(-1)).toBe('event 599');
  });

  it('ends at once when the signal is already aborted', async () => {
    await writeFile(file, line('never read'));
    const seen: CourtEvent[] = [];
    for await (const event of tail(dir, { signal: AbortSignal.abort() })) seen.push(event);
    expect(seen).toEqual([]);
  });

  it('rejects a non-positive poll interval', async () => {
    const iterator = tail(dir, { pollMs: 0 })[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(RangeError);
  });
});
