import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** The subset of an open file the store needs. `node:fs/promises` FileHandle satisfies it. */
export interface SyncedFile {
  writeFile(data: string, encoding: 'utf8'): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/**
 * File system operations used by the store. Injectable so tests can record the call order or
 * simulate a crash at a precise point (for example between write and rename).
 */
export interface FsOps {
  open(path: string, flags: 'wx' | 'r'): Promise<SyncedFile>;
  rename(from: string, to: string): Promise<void>;
  /** Removes a file; succeeds when it does not exist. */
  remove(path: string): Promise<void>;
  /** `mkdir -p`; resolves to the first directory created, or undefined when none was. */
  mkdirp(path: string): Promise<string | undefined>;
  readText(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
}

export const nodeFs: FsOps = {
  open: (path, flags) => open(path, flags),
  rename: (from, to) => rename(from, to),
  remove: (path) => rm(path, { force: true }),
  mkdirp: (path) => mkdir(path, { recursive: true }),
  readText: (path) => readFile(path, 'utf8'),
  readdir: (path) => readdir(path),
};

/** Suffix of in-flight temp files. Readers never open them, so a crash leftover is ignored. */
export const TEMP_SUFFIX = '.tmp';

/** Error codes meaning "this platform cannot fsync a directory" (e.g. Windows); not data loss. */
const DIR_SYNC_UNSUPPORTED = new Set(['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP']);

export function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}

/** fsyncs a directory so a rename or a new entry in it survives an OS crash or power loss. */
export async function fsyncDir(fs: FsOps, dir: string): Promise<void> {
  try {
    const handle = await fs.open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!DIR_SYNC_UNSUPPORTED.has(errorCode(error) ?? '')) throw error;
  }
}

/**
 * `mkdir -p` that makes new directories durable: each new directory's entry lives in its parent,
 * so every parent from the first created directory down to `dir`'s parent is fsynced.
 */
export async function ensureDir(fs: FsOps, dir: string): Promise<void> {
  const first = await fs.mkdirp(dir);
  if (first === undefined) return;
  const parents = [dirname(dir)];
  let current = dir;
  while (current !== first && dirname(current) !== current) {
    current = dirname(current);
    parents.push(dirname(current));
  }
  for (const parent of parents.reverse()) await fsyncDir(fs, parent);
}

/**
 * Atomically replaces `target` with `data`: open a uniquely named temp file beside it, write,
 * fsync the file, close, rename over the target, then fsync the directory. Readers see either the
 * old content or the new content, never a partial file, even with concurrent writers.
 */
export async function writeFileAtomic(fs: FsOps, target: string, data: string): Promise<void> {
  const dir = dirname(target);
  await ensureDir(fs, dir);
  const temp = join(dir, `.${basename(target)}.${randomUUID()}${TEMP_SUFFIX}`);
  try {
    const handle = await fs.open(temp, 'wx');
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, target);
  } catch (error) {
    // Best effort: a temp file that survives (or a real crash) is ignored by every reader.
    await fs.remove(temp).catch(() => undefined);
    throw error;
  }
  await fsyncDir(fs, dir);
}
