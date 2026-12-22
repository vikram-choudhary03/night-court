import type { GitHubClient, Issue } from '../github/client.js';
import type { PrecedentMemory } from '../precedents/index.js';
import { parseDocket } from '../reporter/issue.js';
import { approvalsIn, type Approval } from './records.js';

export interface RatifyDeps {
  github: GitHubClient;
  memory: Pick<PrecedentMemory, 'findByCase' | 'ratify'>;
  docketAuthor: string;
  sonarProject: string;
  botLogin: string;
}

export type RatifyStatus = 'ratified' | 'already_ratified' | 'no_precedent';

export interface RatifyOutcome {
  issue: number;
  caseId: string;
  precedentId: string | null;
  status: RatifyStatus;
}

/** The approvals the action recorded, limited to boxes that are on a genuine docket. */
async function approvalsOf(issue: Issue, deps: RatifyDeps): Promise<Approval[]> {
  const docket = parseDocket(issue.body);
  if (issue.author !== deps.docketAuthor || docket?.project !== deps.sonarProject) return [];
  const listed = new Set(docket.boxes.map((b) => `${b.caseId} ${b.sonarIssueKey}`));
  const recorded = approvalsIn(await deps.github.listComments(issue.number), deps.botLogin);
  return recorded.filter((a) => listed.has(`${a.caseId} ${a.sonarIssueKey}`));
}

export async function ratifyCase(
  memory: RatifyDeps['memory'],
  caseId: string,
): Promise<Pick<RatifyOutcome, 'precedentId' | 'status'>> {
  // The newest SAFE ruling of the case that no later one has overruled.
  const precedent = (await memory.findByCase(caseId)).findLast(
    (p) => p.verdict === 'SAFE' && p.status !== 'overruled',
  );
  if (precedent === undefined) return { precedentId: null, status: 'no_precedent' };
  if (precedent.status === 'ratified') {
    return { precedentId: precedent.id, status: 'already_ratified' };
  }
  await memory.ratify(precedent.id);
  return { precedentId: precedent.id, status: 'ratified' };
}

/** Ratifies the precedent behind every recorded approval. Safe to run any number of times. */
export async function ratifyApprovals(
  deps: RatifyDeps,
  issueNumber?: number,
): Promise<RatifyOutcome[]> {
  const issues =
    issueNumber === undefined
      ? await deps.github.listIssuesBy(deps.docketAuthor)
      : [await deps.github.getIssue(issueNumber)];
  const outcomes: RatifyOutcome[] = [];
  for (const issue of issues) {
    for (const { caseId } of await approvalsOf(issue, deps)) {
      outcomes.push({ issue: issue.number, caseId, ...(await ratifyCase(deps.memory, caseId)) });
    }
  }
  return outcomes;
}
