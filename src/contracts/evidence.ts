import { z } from 'zod';

export const CodeLocationSchema = z
  .object({
    file: z.string().min(1),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    snippet: z.string(),
  })
  .refine((loc) => loc.endLine >= loc.startLine, {
    message: 'endLine must not be before startLine',
    path: ['endLine'],
  });
export type CodeLocation = z.infer<typeof CodeLocationSchema>;

/** One piece of evidence; arguments cite evidence by `id`. */
export const EvidenceItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['code', 'caller', 'data_source', 'git_blame', 'rule', 'sonar_issue', 'note']),
  summary: z.string().min(1),
  location: CodeLocationSchema.optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

/** What a GitHub Actions workflow file says about the flagged job, read by code. */
export const WorkflowContextSchema = z.object({
  triggers: z.array(z.string()),
  /** The `on:` block as YAML. */
  on: z.string(),
  /** Top-level `permissions`, or a note that none are set. */
  permissions: z.string(),
  jobPermissions: z.record(z.string(), z.string()),
  /** Whether, and with what, a forked pull request can run it. */
  forkPullRequests: z.string(),
  /** The job holding the flagged line, when it is inside one. */
  job: z
    .object({
      id: z.string(),
      permissions: z.string(),
      secrets: z.array(z.string()),
      env: z.array(z.string()),
      condition: z.string().optional(),
      uses: z.string().optional(),
      /** The flagged step as YAML. */
      step: z.string().optional(),
    })
    .optional(),
});
export type WorkflowContext = z.infer<typeof WorkflowContextSchema>;

/** Investigator output: everything the court may argue from. */
export const CaseFileSchema = z.object({
  caseId: z.string().min(1),
  flaggedCode: CodeLocationSchema,
  enclosingFunction: z.string().optional(),
  callers: z.array(CodeLocationSchema),
  dataSources: z.array(z.string()),
  codeContext: z.enum(['production', 'test', 'example', 'ci', 'unknown']),
  ruleDescription: z.string(),
  evidence: z.array(EvidenceItemSchema),
  /** Only for cases in `.github/workflows/`. */
  workflow: WorkflowContextSchema.optional(),
});
export type CaseFile = z.infer<typeof CaseFileSchema>;

export const ArgumentSchema = z
  .object({
    caseId: z.string().min(1),
    side: z.enum(['prosecution', 'defense']),
    claims: z.array(z.string().min(1)).min(1),
    evidenceRefs: z.array(z.string().min(1)),
    /** Prosecution only: a concrete attack path, or absent when none exists. */
    attackPath: z.string().optional(),
    /** Prosecution only: it found no honest case for EXPLOITABLE. */
    concedes: z.boolean().optional(),
    /** Why the prosecution concedes. */
    reason: z.string().min(1).optional(),
  })
  .refine((argument) => argument.concedes !== true || argument.reason !== undefined, {
    message: 'a concession needs a reason',
    path: ['reason'],
  });
export type Argument = z.infer<typeof ArgumentSchema>;
