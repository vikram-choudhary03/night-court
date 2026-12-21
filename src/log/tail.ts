import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type CourtEvent, parseCourtEventLine } from '../contracts/events.js';
import { EVENTS_FILE } from './config.js';
import { LineSplitter, isErrnoCode } from './events-file.js';

export interface TailOptions {
  /** Stop following when this aborts. Without it, tail follows until the consumer breaks out. */
  signal?: AbortSignal;
  /** How often to check the file for growth, in ms (default 250). */
  pollMs?: number;
  /** Start at the beginning of the file (default true); false starts with the next new event. */
  fromStart?: boolean;
}

const DEFAULT_POLL_MS = 250;
const CHUNK_BYTES = 64 * 1024;

async function fileSize(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

/** Reads bytes [start, end) in bounded chunks. */
async function* readRange(file: string, start: number, end: number): AsyncGenerator<Buffer> {
  const handle = await open(file, 'r');
  try {
    let position = start;
    while (position < end) {
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, end - position));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) return;
      position += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

/** Offset just after the last complete line, so a line still being written is picked up whole. */
async function endOfLastLine(file: string): Promise<number> {
  const size = await fileSize(file);
  if (size === undefined || size === 0) return 0;
  const handle = await open(file, 'r');
  try {
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - CHUNK_BYTES);
      const buffer = Buffer.alloc(end - start);
      await handle.read(buffer, 0, buffer.length, start);
      const newline = buffer.lastIndexOf(0x0a);
      if (newline !== -1) return start + newline + 1;
      end = start;
    }
    return 0;
  } finally {
    await handle.close();
  }
}

/** Waits `ms`; returns false if the signal aborted first. */
async function pause(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  try {
    await delay(ms, undefined, { signal });
    return true;
  } catch (error) {
    if (signal?.aborted === true) return false;
    throw error;
  }
}

/**
 * Follows runs/<date>/<runId>/events.jsonl as it grows and yields each valid CourtEvent once its
 * line is complete. Waits for the file if it does not exist yet; starts over if it is truncated.
 * Invalid lines are skipped; a partial last line is held back until its newline arrives.
 */
export async function* tail(runDir: string, options: TailOptions = {}): AsyncIterable<CourtEvent> {
  const { signal } = options;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  if (!Number.isFinite(pollMs) || pollMs <= 0) throw new RangeError('pollMs must be > 0');
  const file = join(runDir, EVENTS_FILE);
  const splitter = new LineSplitter();
  let offset = options.fromStart === false ? await endOfLastLine(file) : 0;
  const aborted = (): boolean => signal?.aborted === true;

  while (!aborted()) {
    const size = await fileSize(file);
    if (size !== undefined && size < offset) {
      offset = 0;
      splitter.reset();
    }
    if (size === undefined || size === offset) {
      if (!(await pause(pollMs, signal))) return;
      continue;
    }
    for await (const chunk of readRange(file, offset, size)) {
      offset += chunk.length;
      for (const line of splitter.push(chunk)) {
        const event = parseCourtEventLine(line);
        if (event !== undefined) yield event;
        if (aborted()) return;
      }
    }
  }
}
