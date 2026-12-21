import { z } from 'zod';

export const VerdictSchema = z.enum(['EXPLOITABLE', 'SAFE', 'UNSURE']);
export type Verdict = z.infer<typeof VerdictSchema>;

export const RulingSchema = z.object({
  caseId: z.string().min(1),
  verdict: VerdictSchema,
  confidence: z.number().min(0).max(1),
  reasoning: z.string().min(1),
  citedPrecedents: z.array(z.string().min(1)),
});
export type Ruling = z.infer<typeof RulingSchema>;

export const FixOutcomeSchema = z.enum([
  'pending',
  'pr_opened',
  'passed',
  'failed',
  'incomplete',
  'error',
]);
export type FixOutcome = z.infer<typeof FixOutcomeSchema>;

export const FixAttemptSchema = z.object({
  attempt: z.number().int().positive(),
  branch: z.string().min(1),
  prNumber: z.number().int().positive().optional(),
  tirionSessionId: z.string().min(1).optional(),
  outcome: FixOutcomeSchema,
});
export type FixAttempt = z.infer<typeof FixAttemptSchema>;

export const PrecedentSchema = z.object({
  id: z.string().min(1),
  ruleKey: z.string().min(1),
  pattern: z.string().min(1),
  verdict: VerdictSchema,
  status: z.enum(['pending', 'ratified', 'overruled']),
  /** Id of the earlier precedent this one overrules. */
  overrules: z.string().min(1).optional(),
});
export type Precedent = z.infer<typeof PrecedentSchema>;
