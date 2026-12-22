import { z } from 'zod';
import { CASE_STEPS, type CaseStep, type Checkpoint } from '../contracts/index.js';
import type { CheckpointStore } from '../store/index.js';

const DocketIndexSchema = z.object({ docketIndex: z.number().int().nonnegative() });

export function docketIndexOf(checkpoint: Checkpoint): number {
  const parsed = DocketIndexSchema.safeParse(checkpoint.state);
  return parsed.success ? parsed.data.docketIndex : Number.MAX_SAFE_INTEGER;
}

export function isPast(nextStep: CaseStep, step: CaseStep): boolean {
  return CASE_STEPS.indexOf(nextStep) > CASE_STEPS.indexOf(step);
}

/**
 * Records that `step` is finished and `nextStep` comes next. Keeps the free-form state (the fixer's
 * progress lives there) and never moves a case backwards.
 */
export async function advance(
  store: CheckpointStore,
  runId: string,
  caseId: string,
  step: CaseStep,
  nextStep: CaseStep,
  now: () => Date,
): Promise<void> {
  const current = await store.load(runId, caseId);
  const completed = current?.completedSteps ?? [];
  const next = current !== undefined && isPast(current.nextStep, nextStep);
  await store.save({
    runId,
    caseId,
    nextStep: next ? current.nextStep : nextStep,
    attempt: current?.attempt ?? 1,
    completedSteps: completed.includes(step) ? completed : [...completed, step],
    state: current?.state ?? {},
    savedAt: now().toISOString(),
  });
}
