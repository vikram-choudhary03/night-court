import { z } from 'zod';
import { CaseStepSchema } from './case.js';

export const COURT_EVENT_TYPES = [
  'run.started',
  'case.opened',
  'step.started',
  'step.completed',
  'step.resumed',
  'handoff',
  'ruling',
  'fix.pr_opened',
  'verify.passed',
  'verify.failed',
  'appeal',
  'hung_jury',
  'run.crashed_detected',
  'run.finished',
  'cost',
  /** One line per keep-watch poll, and a case line when a merged fix is re-checked. */
  'heartbeat',
  /** A model refused a call (429 or 503) and the next one of its chain takes over. */
  'model.fallback',
] as const;

export const CourtEventTypeSchema = z.enum(COURT_EVENT_TYPES);
export type CourtEventType = z.infer<typeof CourtEventTypeSchema>;

export const AgentNameSchema = z.enum([
  'bailiff',
  'investigator',
  'prosecutor',
  'defender',
  'judge',
  'fixer',
  'verifier',
  'clerk',
  'reporter',
  'system',
]);
export type AgentName = z.infer<typeof AgentNameSchema>;

/** Payload of a `cost` event's `data`. */
export const CostDataSchema = z.object({
  model: z.string().min(1),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type CostData = z.infer<typeof CostDataSchema>;

/** One line of runs/<date>/<runId>/events.jsonl. A `cost` event's `data` must be a CostData. */
export const CourtEventSchema = z
  .object({
    ts: z.iso.datetime({ offset: true }),
    runId: z.string().min(1),
    caseId: z.string().min(1).optional(),
    step: CaseStepSchema.optional(),
    agent: AgentNameSchema,
    type: CourtEventTypeSchema,
    summary: z.string(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((event) => event.type !== 'cost' || CostDataSchema.safeParse(event.data).success, {
    message: 'a cost event needs data { model, inputTokens, outputTokens }',
    path: ['data'],
  });
export type CourtEvent = z.infer<typeof CourtEventSchema>;

/** Parse one JSONL line; returns undefined for blank, truncated or invalid lines. */
export function parseCourtEventLine(line: string): CourtEvent | undefined {
  if (line.trim() === '') return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  const result = CourtEventSchema.safeParse(raw);
  return result.success ? result.data : undefined;
}
