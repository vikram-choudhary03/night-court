import { z } from 'zod';
import type { GitHubClient } from '../github/client.js';
import { inert, parseDocket, type DocketBox } from '../reporter/issue.js';
import { oneLine } from '../reporter/sanitize.js';
import type { SonarClient } from '../sonar/index.js';
import { approvalMarker, approvalsIn } from './records.js';

/** The parts of the `issues.edited` payload we trust GitHub for. The body is re-read, not taken. */
export const IssueEventSchema = z.object({
  action: z.string(),
  issue: z.object({ number: z.number().int().positive() }),
  sender: z.object({
    login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$/),
    type: z.string(),
  }),
});

export interface ApproveDeps {
  github: GitHubClient;
  sonar: Pick<SonarClient, 'acceptIssue'>;
  /** `owner/name` of the repository holding the docket. */
  repo: string;
  /** Login that opens docket issues; an issue by anyone else is ignored. */
  docketAuthor: string;
  /** The only Sonar project issues may be accepted in. */
  sonarProject: string;
  /** Login the replies are posted as. */
  botLogin: string;
}

export type ApproveResult =
  | { status: 'ignored'; reason: string }
  | { status: 'processed'; approved: string[]; failed: string[] };

const WRITE_PERMISSIONS = new Set(['admin', 'write']);

const ignored = (reason: string): ApproveResult => ({ status: 'ignored', reason });

/** The court's finding as written on a Sonar issue, by every way of approving it. */
export function courtFinding(confidence: number | null, reason: string): string {
  const sure = confidence === null ? 'n/a' : confidence.toFixed(2);
  return `Night Court ruled this SAFE (confidence ${sure}): ${reason}`;
}

function sonarComment(box: DocketBox, deps: ApproveDeps, issueNumber: number): string {
  // Deterministic, so a re-run finds the same comment and does not add it twice.
  return (
    `${courtFinding(box.confidence, box.reason)}\n\n` +
    `Approved by a maintainer on docket ${deps.repo}#${issueNumber}.`
  );
}

interface Outcome {
  box: DocketBox;
  error?: string;
}

function reply(actor: string, issueNumber: number, outcomes: readonly Outcome[]): string {
  const approved = outcomes.filter((o) => o.error === undefined);
  const failed = outcomes.filter((o) => o.error !== undefined);
  const lines: string[] = [];
  if (approved.length > 0) {
    lines.push(`Accepted in SonarQube, approved by @${actor}:`, '');
    for (const { box } of approved) {
      lines.push(
        `- #${box.caseId} \`${box.sonarIssueKey}\`: accepted, reasoning added as a comment. ` +
          approvalMarker(box),
      );
    }
    lines.push(
      '',
      'The precedents are **not ratified yet**: the precedent store is local to the court ' +
        `machine. Run \`npm run ratify -- --issue ${issueNumber}\` there.`,
    );
  }
  if (failed.length > 0) {
    lines.push('', 'Not accepted (untick and tick the box again to retry):', '');
    for (const { box, error } of failed) {
      lines.push(`- #${box.caseId} \`${box.sonarIssueKey}\`: ${inert(error ?? '')}`);
    }
  }
  return lines.join('\n').trim();
}

/**
 * Accepts every ticked, not yet approved box of a docket issue. It works from the current body
 * and the replies already posted, not from the edit's diff: GitHub drops superseded queued runs,
 * and a crashed run is simply run again.
 */
export async function approve(payload: unknown, deps: ApproveDeps): Promise<ApproveResult> {
  const event = IssueEventSchema.parse(payload);
  if (event.action !== 'edited') return ignored('not an edit');
  if (event.sender.type === 'Bot') return ignored('edit by a bot');
  const actor = event.sender.login;
  if (!WRITE_PERMISSIONS.has(await deps.github.permissionOf(actor))) {
    return ignored(`${actor} has no write access`);
  }

  const issue = await deps.github.getIssue(event.issue.number);
  if (issue.isPullRequest) return ignored('a pull request');
  if (issue.author !== deps.docketAuthor) return ignored('not opened by the docket author');
  const docket = parseDocket(issue.body);
  if (docket === undefined) return ignored('not a docket issue');
  if (docket.project !== deps.sonarProject) return ignored('docket of another Sonar project');

  const comments = await deps.github.listComments(issue.number);
  const done = new Set(approvalsIn(comments, deps.botLogin).map((a) => a.sonarIssueKey));
  const pending = docket.boxes.filter((box) => box.ticked && !done.has(box.sonarIssueKey));
  if (pending.length === 0) return ignored('no newly ticked box');

  const outcomes: Outcome[] = [];
  for (const box of pending) {
    try {
      await deps.sonar.acceptIssue(box.sonarIssueKey, sonarComment(box, deps, issue.number), {
        projectKey: deps.sonarProject,
      });
      outcomes.push({ box });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcomes.push({ box, error: oneLine(message) });
    }
  }

  const body = reply(actor, issue.number, outcomes);
  const posted = comments.some((c) => c.author === deps.botLogin && c.body.trim() === body);
  if (!posted) await deps.github.createComment(issue.number, body);

  const keys = (ok: boolean) =>
    outcomes.filter((o) => (o.error === undefined) === ok).map((o) => o.box.sonarIssueKey);
  return { status: 'processed', approved: keys(true), failed: keys(false) };
}
