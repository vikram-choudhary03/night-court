/**
 * The two human decisions. Both work only on SAFE rulings the court stored for a real run, and
 * only approval ever writes to SonarQube.
 */
import { courtFinding } from '../approval/approve.js';
import { ratifyCase } from '../approval/ratify.js';
import type { Case, Precedent, Ruling } from '../contracts/index.js';
import { oneLine } from '../reporter/index.js';
import { CaseStore } from '../store/index.js';
import { caseOf, openRun, scrubText, type McpContext, type Run } from './context.js';

interface SafeCase {
  readonly courtCase: Case;
  readonly ruling: Ruling;
}

export type Decision = 'approved' | 'rejected' | 'pending';

/** What the user already decided, as far as the precedent store remembers it. */
export function decisionOf(precedents: readonly Precedent[]): Decision {
  const safe = precedents.filter((p) => p.verdict === 'SAFE');
  if (safe.some((p) => p.status === 'ratified')) return 'approved';
  return safe.length > 0 && safe.every((p) => p.status === 'overruled') ? 'rejected' : 'pending';
}

async function decidableRun(ctx: McpContext, runId: string | undefined): Promise<Run> {
  const run = await openRun(ctx, runId);
  if (run.mock) {
    throw new Error(`run ${run.runId} is a mock run: its verdicts are not about real issues`);
  }
  return run;
}

/** Throws unless the court's stored ruling on this case is SAFE. */
async function safeCase(run: Run, caseId: string): Promise<SafeCase> {
  const view = await caseOf(run, caseId);
  const store = new CaseStore({ rootDir: run.storeRoot });
  const courtCase = await store.loadCase(run.runId, caseId);
  const ruling = await store.loadRuling(run.runId, caseId);
  if (courtCase === undefined || ruling?.verdict !== 'SAFE' || view.outcome !== 'safe') {
    throw new Error(`case ${caseId} was not ruled SAFE by the court (${view.outcome})`);
  }
  return { courtCase, ruling };
}

function configuredProject({ env }: McpContext): string {
  const project = env.SONAR_TARGET_PROJECT || env.DOCKET_SONAR_PROJECT;
  if (!project) throw new Error('set SONAR_TARGET_PROJECT to the Sonar project to approve in');
  return project;
}

async function accept(ctx: McpContext, project: string, { courtCase, ruling }: SafeCase) {
  const base = { caseId: courtCase.id, sonarIssueKey: courtCase.sonarIssueKey };
  const comment =
    `${courtFinding(ruling.confidence, oneLine(ruling.reasoning))}\n\n` +
    'Approved by the user through the Night Court MCP server.';
  try {
    await ctx.sonar().acceptIssue(courtCase.sonarIssueKey, comment, { projectKey: project });
    const { status } = await ratifyCase(ctx.memory(), courtCase.id);
    return { ...base, accepted: true, precedent: status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...base, accepted: false, error: scrubText(message, ctx.env) };
  }
}

/** Accepts the issues in SonarQube and ratifies their precedents. Safe to repeat. */
export async function approveVerdicts(ctx: McpContext, caseIds: readonly string[], runId?: string) {
  const project = configuredProject(ctx);
  const run = await decidableRun(ctx, runId);
  return ctx.decisions(async () => {
    // Every case is checked before any is accepted.
    const cases: SafeCase[] = [];
    for (const caseId of new Set(caseIds)) {
      const found = await safeCase(run, caseId);
      if (decisionOf(await ctx.memory().findByCase(caseId)) === 'rejected') {
        throw new Error(`case ${caseId} was rejected by the user; it cannot be approved`);
      }
      cases.push(found);
    }
    const results = [];
    for (const found of cases) results.push(await accept(ctx, project, found));
    return { runId: run.runId, project, results };
  });
}

/** Overrules the SAFE precedent with an UNSURE one. Never talks to SonarQube. */
export async function rejectVerdict(
  ctx: McpContext,
  caseId: string,
  reason: string,
  runId?: string,
) {
  const run = await decidableRun(ctx, runId);
  return ctx.decisions(async () => {
    const { courtCase, ruling } = await safeCase(run, caseId);
    const memory = ctx.memory();
    const precedents = await memory.findByCase(caseId);
    const decision = decisionOf(precedents);
    const result = { runId: run.runId, caseId, status: 'rejected' };
    if (decision === 'rejected') return { ...result, status: 'already_rejected' };
    if (decision === 'approved') {
      throw new Error(`case ${caseId} is already approved; reopen the issue in SonarQube instead`);
    }
    const safe = precedents.findLast((p) => p.verdict === 'SAFE' && p.status !== 'overruled');
    if (safe === undefined) throw new Error(`case ${caseId} has no precedent to overrule here`);
    const rejection = await memory.record(
      {
        ...ruling,
        verdict: 'UNSURE',
        confidence: 1,
        reasoning: `Rejected by the user: ${scrubText(reason, ctx.env)}`,
        citedPrecedents: [safe.id],
      },
      courtCase,
    );
    await memory.overrule(safe.id, rejection.id);
    return result;
  });
}
