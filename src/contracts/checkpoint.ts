import { z } from 'zod';
import { CaseStepSchema } from './case.js';

export const CheckpointSchema = z.object({
  runId: z.string().min(1),
  caseId: z.string().min(1),
  nextStep: CaseStepSchema,
  /** Fix attempt the case is on (1, then 2 and 3 after appeals); part of every step's idempotency key. */
  attempt: z.number().int().positive(),
  completedSteps: z.array(CaseStepSchema),
  state: z.record(z.string(), z.unknown()),
  savedAt: z.iso.datetime({ offset: true }),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;
