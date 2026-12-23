/** Which run is the latest court run, and how it was configured. */
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { errorCode } from '../store/fs.js';
import { isSafeId, nodeFs, writeFileAtomic } from '../store/index.js';

const LATEST_FILE = 'court-latest.json';

export const RunManifestSchema = z.object({
  runId: z.string().refine(isSafeId, 'not a safe run id'),
  mock: z.boolean(),
  limit: z.number().int().positive().optional(),
  /** Chosen Sonar issue keys; absent for a whole docket. */
  cases: z.array(z.string().min(1)).min(1).optional(),
  /** Keep watch until this many hours after `createdAt`. */
  minHours: z.number().positive().optional(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type RunManifest = z.infer<typeof RunManifestSchema>;

export function newRunId(now: Date): string {
  const stamp = now.toISOString().replaceAll('-', '').replaceAll(':', '').replaceAll('.', '');
  return `court-${stamp}-${randomBytes(3).toString('hex')}`;
}

/** The last started court run, or undefined when there has been none. Throws on a damaged file. */
export async function readLatestRun(runsRoot: string): Promise<RunManifest | undefined> {
  let text: string;
  try {
    text = await readFile(join(runsRoot, LATEST_FILE), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  return RunManifestSchema.parse(JSON.parse(text));
}

export async function writeLatestRun(runsRoot: string, manifest: RunManifest): Promise<void> {
  const data = RunManifestSchema.parse(manifest);
  await writeFileAtomic(nodeFs, join(runsRoot, LATEST_FILE), `${JSON.stringify(data)}\n`);
}

/** Ids of the runs with stored work under `storeRoot`. */
export async function storedRunIds(storeRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(storeRoot, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && isSafeId(e.name)).map((e) => e.name);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
}
