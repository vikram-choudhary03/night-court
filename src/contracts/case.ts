import { z } from 'zod';

/** Ordered steps of one court case. A checkpoint's `nextStep` is always one of these. */
export const CASE_STEPS = [
  'intake',
  'investigate',
  'argue',
  'judge',
  'fix',
  'verify',
  'done',
] as const;

export const CaseStepSchema = z.enum(CASE_STEPS);
export type CaseStep = z.infer<typeof CaseStepSchema>;

/** SonarQube Cloud impact severities. */
export const SeveritySchema = z.enum(['BLOCKER', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
export type Severity = z.infer<typeof SeveritySchema>;

/** Where a case currently stands, as shown on the docket. */
export const CaseStatusSchema = z.enum([
  'open',
  'in_progress',
  'fixed',
  'needs_human',
  'hung_jury',
  'closed',
]);
export type CaseStatus = z.infer<typeof CaseStatusSchema>;

export const CaseSchema = z.object({
  id: z.string().min(1),
  sonarIssueKey: z.string().min(1),
  rule: z.string().min(1),
  severity: SeveritySchema,
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  message: z.string(),
  tags: z.array(z.string()),
  status: CaseStatusSchema,
});
export type Case = z.infer<typeof CaseSchema>;

/** The step that follows `step`; `done` is terminal and returns `done`. */
export function nextCaseStep(step: CaseStep): CaseStep {
  const index = CASE_STEPS.indexOf(step);
  return CASE_STEPS[Math.min(index + 1, CASE_STEPS.length - 1)] ?? 'done';
}
