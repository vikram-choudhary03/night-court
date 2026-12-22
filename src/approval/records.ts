/**
 * What the action has approved, kept as hidden markers in its own issue replies. Anyone can
 * comment on an issue, so only comments by the action's account count.
 */
import type { Comment } from '../github/client.js';

/** The account a workflow's GITHUB_TOKEN comments as. */
export const ACTION_LOGIN = 'github-actions[bot]';

const MARKER = /<!-- nc:approved case=([\w-]{1,120}) key=([\w-]{1,100}) -->/g;

export interface Approval {
  caseId: string;
  sonarIssueKey: string;
}

export function approvalMarker({ caseId, sonarIssueKey }: Approval): string {
  return `<!-- nc:approved case=${caseId} key=${sonarIssueKey} -->`;
}

export function approvalsIn(comments: readonly Comment[], botLogin: string): Approval[] {
  const byKey = new Map<string, Approval>();
  for (const comment of comments) {
    if (comment.author !== botLogin) continue;
    for (const [, caseId = '', sonarIssueKey = ''] of comment.body.matchAll(MARKER)) {
      byKey.set(sonarIssueKey, { caseId, sonarIssueKey });
    }
  }
  return [...byKey.values()];
}
