import { z } from 'zod';

/** Where the report links to. Every URL is built here from validated parts, always https. */
const RepoSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
  .refine((repo) => !/\/\.{1,2}$/.test(repo), 'not a repository name');

export const LinkConfigSchema = z.object({
  /** Repository the fix PRs are opened on. */
  repo: RepoSchema.default('vikram-choudhary03/streamlink'),
  /** Repository that holds the docket issue. */
  docketRepo: RepoSchema.default('vikram-choudhary03/night-court'),
  docketIssue: z.number().int().positive().optional(),
  sonarProject: z
    .string()
    .regex(/^[\w.:-]{1,200}$/)
    .default('vikram-choudhary03_streamlink'),
});
export type LinkConfig = z.infer<typeof LinkConfigSchema>;
export type LinkOptions = z.input<typeof LinkConfigSchema>;

const ISSUE_KEY = /^[\w-]{1,100}$/;

/** The docket issue, or the list of docket issues while its number is not known yet. */
export function docketUrl(config: LinkConfig): string {
  const base = `https://github.com/${config.docketRepo}/issues`;
  return config.docketIssue === undefined
    ? `${base}?q=is%3Aissue+docket`
    : `${base}/${config.docketIssue}`;
}

export function prUrl(config: LinkConfig, prNumber: number): string {
  return `https://github.com/${config.repo}/pull/${prNumber}`;
}

export function sonarPrUrl(config: LinkConfig, prNumber: number): string {
  const id = encodeURIComponent(config.sonarProject);
  return `https://sonarcloud.io/summary/new_code?id=${id}&pullRequest=${prNumber}`;
}

export function sonarIssueUrl(config: LinkConfig, issueKey: string): string | null {
  if (!ISSUE_KEY.test(issueKey)) return null;
  const id = encodeURIComponent(config.sonarProject);
  return `https://sonarcloud.io/project/issues?id=${id}&open=${issueKey}`;
}
