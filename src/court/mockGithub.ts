/**
 * The mock GitHub's memory. Like the real one it outlives the court process, so a court that was
 * killed and resumed sees the pull requests it already opened and merged.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { errorCode } from '../store/fs.js';

const EntrySchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('open'), pr: z.number().int().positive(), branch: z.string().min(1) }),
  z.object({ op: z.literal('merge'), pr: z.number().int().positive() }),
]);
export type GithubEntry = z.infer<typeof EntrySchema>;

/** Every request the mock GitHub accepted, in order. A line cut short by a kill is skipped. */
export async function readGithubLog(path: string): Promise<GithubEntry[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').flatMap((line) => {
    try {
      return [EntrySchema.parse(JSON.parse(line))];
    } catch {
      return [];
    }
  });
}

export async function appendGithubLog(path: string, entry: GithubEntry): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // The leading newline keeps a torn earlier line from swallowing this one.
  await appendFile(path, `\n${JSON.stringify(entry)}\n`);
}
