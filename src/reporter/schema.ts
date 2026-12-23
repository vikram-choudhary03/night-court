import { z } from 'zod';

/** report.json: the contract the GitHub issue (P15) and notifications (P16) read. */
const HttpsUrl = z.url({ protocol: /^https$/ });

const count = z.number().int().nonnegative();

export const HeadlineSchema = z.object({
  casesHeard: count,
  /** Cases the run said it would hear (`run.started`), when it said. */
  casesOnDocket: count.nullable(),
  durationSeconds: count,
  /** Seconds the court was down (crash to resume) within `durationSeconds`; 0 for older reports. */
  downSeconds: count.default(0),
  /** Fix PRs that passed the SonarQube quality gate. */
  fixesMerged: count,
  ruledSafe: count,
  hungJuries: count,
  /** Unresolved cases that are not hung juries. */
  needsHuman: count,
  /** Sum of the `usd` the agents reported; null when any model call did not report one. */
  costUsd: z.number().nonnegative().nullable(),
  inputTokens: count,
  outputTokens: count,
  restarts: count,
  /** Court rule: only a human may accept an issue as safe. */
  agentsMarkedSafe: z.literal(0),
});
export type Headline = z.infer<typeof HeadlineSchema>;

const CaseRefSchema = z.object({
  caseId: z.string().min(1),
  rule: z.string().min(1),
  /** Null when the case store has no record of the case (events carry no file). */
  file: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  sonarIssueKey: z.string().nullable(),
  /** One line of plain text (not HTML or Markdown escaped): escape it for your output. */
  reasoning: z.string(),
  /** Path of the case page, relative to the report directory. */
  page: z.string().min(1),
});

export const SafeVerdictSchema = CaseRefSchema.extend({
  confidence: z.number().min(0).max(1).nullable(),
  precedentId: z.string().nullable(),
});
export type SafeVerdict = z.infer<typeof SafeVerdictSchema>;

export const HungJurySchema = CaseRefSchema;
export type HungJury = z.infer<typeof HungJurySchema>;

export const FixedCaseSchema = CaseRefSchema.extend({
  prNumber: z.number().int().positive().nullable(),
  prUrl: HttpsUrl.nullable(),
  sonarUrl: HttpsUrl.nullable(),
});
export type FixedCase = z.infer<typeof FixedCaseSchema>;

/** One thing that went wrong in the night, and what the court did about it. Plain text. */
export const TroubleSchema = z.object({
  kind: z.string().regex(/^[a-z_]{1,40}$/),
  count: count,
  title: z.string().max(400),
  handled: z.string().max(400),
});
export type TroubleRef = z.infer<typeof TroubleSchema>;

export const ReportSchema = z.object({
  schemaVersion: z.literal(1),
  /** True for the committed fixture run: consumers must not present it as a real night. */
  sample: z.boolean(),
  runId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  docketUrl: HttpsUrl,
  headline: HeadlineSchema,
  safeVerdicts: z.array(SafeVerdictSchema),
  hungJuries: z.array(HungJurySchema),
  needsHuman: z.array(CaseRefSchema),
  fixed: z.array(FixedCaseSchema),
  /** What went wrong, worst first. Older reports have none. */
  troubles: z.array(TroubleSchema).default([]),
});
export type Report = z.infer<typeof ReportSchema>;
