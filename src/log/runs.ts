import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { EVENTS_FILE, assertPathSegment, resolveRunsRoot } from './config.js';
import { isErrnoCode } from './events-file.js';

const DATE_DIR = /^\d{4}-\d{2}-\d{2}$/;

/** runs/<date>/<runId>, after checking both are safe directory names. */
export function runDirPath(runsRoot: string, date: string, runId: string): string {
  if (!DATE_DIR.test(date)) throw new Error(`run date "${date}" is not YYYY-MM-DD`);
  return join(runsRoot, date, assertPathSegment(runId, 'run id'));
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) return [];
    throw error;
  }
}

/** Date directories under the runs root, newest date first. */
async function listDateDirs(runsRoot: string): Promise<string[]> {
  const names = await listDirs(runsRoot);
  return names.filter((name) => DATE_DIR.test(name)).sort((a, b) => b.localeCompare(a));
}

/** The existing directory of `runId` under any date (newest date wins), if there is one. */
export async function findRunDir(runsRoot: string, runId: string): Promise<string | undefined> {
  assertPathSegment(runId, 'run id');
  for (const date of await listDateDirs(runsRoot)) {
    const runs = await listDirs(join(runsRoot, date));
    if (runs.includes(runId)) return join(runsRoot, date, runId);
  }
  return undefined;
}

/** Last write to the run: its events file, or the directory itself before the first event. */
async function lastActivity(runDir: string): Promise<number> {
  try {
    return (await stat(join(runDir, EVENTS_FILE))).mtimeMs;
  } catch (error) {
    if (!isErrnoCode(error, 'ENOENT')) throw error;
    return (await stat(runDir)).mtimeMs;
  }
}

/**
 * The most recently active run directory under runs/<date>/<runId>/ (newest events.jsonl write;
 * ties go to the later date, then the later run id), or undefined when there are no runs.
 */
export async function findLatestRunDir(
  runsRoot: string = resolveRunsRoot(),
): Promise<string | undefined> {
  let latest: { dir: string; activity: number } | undefined;
  for (const date of await listDateDirs(runsRoot)) {
    const runIds = (await listDirs(join(runsRoot, date))).sort((a, b) => b.localeCompare(a));
    for (const runId of runIds) {
      const dir = join(runsRoot, date, runId);
      const activity = await lastActivity(dir);
      if (latest === undefined || activity > latest.activity) latest = { dir, activity };
    }
  }
  return latest?.dir;
}
