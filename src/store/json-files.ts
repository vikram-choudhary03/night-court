import { z } from 'zod';
import { errorCode, writeFileAtomic, type FsOps } from './fs.js';

export type CorruptReason = 'invalid-json' | 'invalid-schema' | 'mismatch';

/** A file that exists but cannot be trusted. Readers treat it as absent and report it. */
export interface CorruptFile {
  path: string;
  reason: CorruptReason;
  message: string;
}

export type CorruptFileHandler = (issue: CorruptFile) => void;

export type ReadResult<T> =
  { status: 'ok'; value: T } | { status: 'absent' } | { status: 'corrupt'; issue: CorruptFile };

/** Extra consistency check after schema validation; returns a reason when the value is wrong. */
export type ValueCheck<T> = (value: T) => string | undefined;

/** Builds a check that a field of the stored value equals what its path says it should be. */
export function expectField<T>(
  label: string,
  pick: (value: T) => unknown,
  expected: unknown,
): ValueCheck<T> {
  return (value) => {
    const actual = pick(value);
    return actual === expected
      ? undefined
      : `${label} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;
  };
}

function corrupt(path: string, reason: CorruptReason, message: string): ReadResult<never> {
  return { status: 'corrupt', issue: { path, reason, message } };
}

/** Reads and validates a JSON file. Missing is `absent`; unparseable or invalid is `corrupt`. */
export async function readJsonFile<T>(
  fs: FsOps,
  path: string,
  schema: z.ZodType<T>,
  check?: ValueCheck<T>,
): Promise<ReadResult<T>> {
  let text: string;
  try {
    text = await fs.readText(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { status: 'absent' };
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return corrupt(path, 'invalid-json', error instanceof Error ? error.message : 'not JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return corrupt(path, 'invalid-schema', z.prettifyError(parsed.error));
  const mismatch = check?.(parsed.data);
  if (mismatch !== undefined) return corrupt(path, 'mismatch', mismatch);
  return { status: 'ok', value: parsed.data };
}

/** Typed JSON file access shared by the stores: validate on write and on read. */
export class JsonFiles {
  constructor(
    private readonly fs: FsOps,
    private readonly onCorrupt: CorruptFileHandler | undefined,
  ) {}

  /** Validates `value` (throws a ZodError on invalid input) and writes it atomically. */
  async write<T>(path: string, schema: z.ZodType<T>, value: T): Promise<void> {
    const data = schema.parse(value);
    await writeFileAtomic(this.fs, path, `${JSON.stringify(data, null, 2)}\n`);
  }

  /** The validated value, or undefined when the file is missing or corrupt (reported). */
  async read<T>(path: string, schema: z.ZodType<T>, check?: ValueCheck<T>): Promise<T | undefined> {
    const result = await readJsonFile(this.fs, path, schema, check);
    if (result.status === 'corrupt') this.onCorrupt?.(result.issue);
    return result.status === 'ok' ? result.value : undefined;
  }

  /** Sorted entry names of a directory; empty when it does not exist. */
  async list(dir: string): Promise<string[]> {
    try {
      return (await this.fs.readdir(dir)).sort((a, b) => a.localeCompare(b));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
  }
}
