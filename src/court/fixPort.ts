import { FixAttemptSchema } from '../contracts/index.js';
import { fix, storeCheckpoint, type FixerDeps } from '../fixer/index.js';
import { CheckpointStore, type StoreOptions } from '../store/index.js';
import type { FixPortFn } from './types.js';

/**
 * The fixer behind the court's port. Its progress (session id, PR number) lives in the case
 * checkpoint, so a repeated call resumes instead of opening a second pull request.
 */
export function createFixPort(
  deps: Omit<FixerDeps, 'checkpoint' | 'onEvent'>,
  store: StoreOptions,
): FixPortFn {
  const checkpoints = new CheckpointStore(store);
  return async (input, { runId, caseId, log }) => {
    const result = await fix(input, {
      ...deps,
      checkpoint: storeCheckpoint(checkpoints, runId, caseId, input.attempt),
      onEvent: async (event) => {
        await log(event);
      },
    });
    // Drops the fixer's extra fields; only the contract is stored.
    return FixAttemptSchema.parse(result);
  };
}
