import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { type CourtEvent, parseCourtEventLine } from '../contracts/events.js';
import { EVENTS_FILE } from './config.js';

/**
 * Splits a growing byte stream into complete lines. Bytes after the last newline (a line still being
 * written, or a line cut short by a crash) stay pending until their newline arrives. Multi-byte
 * characters split across chunks are reassembled.
 */
export class LineSplitter {
  private decoder = new StringDecoder('utf8');
  private pending = '';

  push(chunk: Buffer): string[] {
    const lines = (this.pending + this.decoder.write(chunk)).split('\n');
    this.pending = lines.pop() ?? '';
    return lines;
  }

  reset(): void {
    this.decoder = new StringDecoder('utf8');
    this.pending = '';
  }
}

/** Valid events from complete lines; blank, invalid and unterminated lines are skipped. */
export function parseEventLines(lines: readonly string[]): CourtEvent[] {
  const events: CourtEvent[] = [];
  for (const line of lines) {
    const event = parseCourtEventLine(line);
    if (event !== undefined) events.push(event);
  }
  return events;
}

/** True when `error` is a Node file-system error with the given code. */
export function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

/** Reads the raw events file; an absent file reads as empty. */
export async function readEventsBuffer(runDir: string): Promise<Buffer> {
  try {
    return await readFile(join(runDir, EVENTS_FILE));
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return Buffer.alloc(0);
    throw error;
  }
}

/** All valid events currently in runs/<date>/<runId>/events.jsonl, in file order. */
export async function readEvents(runDir: string): Promise<CourtEvent[]> {
  const splitter = new LineSplitter();
  return parseEventLines(splitter.push(await readEventsBuffer(runDir)));
}
