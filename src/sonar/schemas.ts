import { z } from 'zod';

/** Zod schemas for the parts of SonarQube Cloud Web API responses that night-court reads. */

export const SonarImpactSchema = z.object({
  softwareQuality: z.string(),
  severity: z.string(),
});

export const SonarCommentSchema = z.object({
  key: z.string(),
  markdown: z.string().optional(),
  htmlText: z.string().optional(),
});

export const SonarIssueSchema = z.object({
  key: z.string().min(1),
  rule: z.string().min(1),
  component: z.string().min(1),
  project: z.string().optional(),
  line: z.number().int().positive().optional(),
  message: z.string().default(''),
  tags: z.array(z.string()).default([]),
  impacts: z.array(SonarImpactSchema).default([]),
  status: z.string().optional(),
  issueStatus: z.string().optional(),
  resolution: z.string().optional(),
  comments: z.array(SonarCommentSchema).default([]),
  transitions: z.array(z.string()).optional(),
});
export type SonarIssue = z.infer<typeof SonarIssueSchema>;

export const SonarIssuesSearchSchema = z.object({
  paging: z.object({
    pageIndex: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
  issues: z.array(SonarIssueSchema),
});
export type SonarIssuesSearch = z.infer<typeof SonarIssuesSearchSchema>;

/** Response of POST api/issues/do_transition and api/issues/add_comment. */
export const SonarIssueEnvelopeSchema = z.object({ issue: SonarIssueSchema });

export const SonarProjectStatusSchema = z.object({
  projectStatus: z.object({
    status: z.enum(['OK', 'WARN', 'ERROR', 'NONE']),
  }),
});

/** GET api/rules/show. Anonymous SonarQube Cloud answers carry no description fields. */
export const SonarRuleShowSchema = z.object({
  rule: z.object({
    key: z.string().min(1),
    name: z.string(),
    htmlDesc: z.string().optional(),
    mdDesc: z.string().optional(),
    descriptionSections: z.array(z.object({ content: z.string() })).default([]),
  }),
});

/** Body of a Sonar Web API error response, e.g. `{"errors":[{"msg":"..."}]}`. */
export const SonarErrorBodySchema = z.object({
  errors: z.array(z.object({ msg: z.string() })),
});
