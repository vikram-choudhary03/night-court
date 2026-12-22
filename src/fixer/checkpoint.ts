import { z } from 'zod';
import type { CheckpointStore } from '../store/index.js';

/** What the Fixer needs to survive a crash: saved as soon as each value is known. */
export interface FixerProgress {
  tirionSessionId?: string;
  prNumber?: number;
  /** Branch head before an appeal's tirion run, to tell whether the run added a commit. */
  startHead?: string;
}

export interface FixerCheckpoint {
  load(): Promise<FixerProgress>;
  /** Merges `patch` into the saved progress. */
  save(patch: FixerProgress): Promise<void>;
}

const ProgressSchema = z.object({
  tirionSessionId: z.string().min(1).optional(),
  prNumber: z.number().int().positive().optional(),
  startHead: z.string().min(1).optional(),
});
const StateSchema = z.object({ fixer: z.record(z.string(), ProgressSchema) });

/**
 * Keeps the progress in the case checkpoint's free-form `state.fixer[<attempt>]`, so no contract
 * changes are needed. Creates a checkpoint (`nextStep: 'fix'`) when the case has none yet.
 */
export function storeCheckpoint(
  store: CheckpointStore,
  runId: string,
  caseId: string,
  attempt: number,
  now: () => Date = () => new Date(),
): FixerCheckpoint {
  const key = String(attempt);
  const load = async (): Promise<FixerProgress> => {
    const cp = await store.load(runId, caseId);
    const state = StateSchema.safeParse(cp?.state);
    return state.success ? (state.data.fixer[key] ?? {}) : {};
  };
  return {
    load,
    async save(patch) {
      const cp = await store.load(runId, caseId);
      const state = StateSchema.safeParse(cp?.state);
      const fixer = state.success ? state.data.fixer : {};
      await store.save({
        runId,
        caseId,
        nextStep: cp?.nextStep ?? 'fix',
        attempt: cp?.attempt ?? attempt,
        completedSteps: cp?.completedSteps ?? [],
        state: { ...cp?.state, fixer: { ...fixer, [key]: { ...fixer[key], ...patch } } },
        savedAt: now().toISOString(),
      });
    },
  };
}
