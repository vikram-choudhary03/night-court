/**
 * The mock GitHub's memory. Like the real one it outlives the court process, so a court that was
 * killed and resumed sees the pull requests it already opened and merged.
 */
import { z } from 'zod';
import { appendLog, readLog } from './mockLog.js';

const PrNumber = z.number().int().positive();
const EntrySchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('open'),
    pr: PrNumber,
    branch: z.string().min(1),
    caseId: z.string().min(1),
  }),
  z.object({ op: z.literal('merge'), pr: PrNumber }),
]);
export type GithubEntry = z.infer<typeof EntrySchema>;

/** Every request the mock GitHub received, in order; repeats are kept. */
export const readGithubLog = (path: string): Promise<GithubEntry[]> => readLog(path, EntrySchema);

export const appendGithubLog = (path: string, entry: GithubEntry): Promise<void> =>
  appendLog(path, entry);
