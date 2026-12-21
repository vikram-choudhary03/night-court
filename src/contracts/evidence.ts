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
});
export type CaseFile = z.infer<typeof CaseFileSchema>;

export const ArgumentSchema = z.object({
  caseId: z.string().min(1),
  side: z.enum(['prosecution', 'defense']),
  claims: z.array(z.string().min(1)).min(1),
  evidenceRefs: z.array(z.string().min(1)),
  /** Prosecution only: a concrete attack path, or absent when none exists. */
  attackPath: z.string().optional(),
});
export type Argument = z.infer<typeof ArgumentSchema>;
