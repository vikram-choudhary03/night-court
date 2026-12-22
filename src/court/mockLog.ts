/** Append-only JSON-lines files the mocks write. They outlive a killed court process. */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { z } from 'zod';
import { errorCode } from '../store/fs.js';

/** The entries of a log, in order; none when there is no file. A line cut short by a kill is skipped. */
export async function readLog<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').flatMap((line) => {
    try {
      return [schema.parse(JSON.parse(line))];
    } catch {
      return [];
    }
  });
}

export async function appendLog(path: string, entry: object): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // The leading newline keeps a torn earlier line from swallowing this one.
  await appendFile(path, `\n${JSON.stringify(entry)}\n`);
}
