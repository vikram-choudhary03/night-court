/** The docket: which cases a run hears, and in what order. */
import type { Case, Severity } from '../contracts/index.js';
import { storedRunIds } from './runs.js';
import type { CourtContext } from './types.js';

const RANK: Readonly<Record<Severity, number>> = {
  BLOCKER: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4,
};

/** Most severe first; cases of one severity keep the order they came in. */
export function bySeverity(cases: readonly Case[]): Case[] {
  return [...cases].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** Stores a case and its first checkpoint; a case already stored is left alone. */
export async function storeCase(
  ctx: CourtContext,
  courtCase: Case,
  state: Record<string, unknown>,
): Promise<void> {
  if ((await ctx.checkpoints.load(ctx.runId, courtCase.id)) !== undefined) return;
  await ctx.cases.saveCase(ctx.runId, courtCase);
  await ctx.checkpoints.save({
    runId: ctx.runId,
    caseId: courtCase.id,
    nextStep: 'intake',
    attempt: 1,
    completedSteps: [],
    state,
    savedAt: ctx.now().toISOString(),
  });
}

/** Cases that no earlier run finished and no precedent already rules on. */
async function openCases(
  ctx: CourtContext,
  storeRoot: string,
  found: readonly Case[],
): Promise<Case[]> {
  const ruled = await ctx.ports.precedents.ruledCaseIds();
  const earlier = (await storedRunIds(storeRoot)).filter((id) => id !== ctx.runId);
  const open: Case[] = [];
  for (const courtCase of found) {
    // A case this run has already stored stays on its own docket.
    const own = await ctx.checkpoints.load(ctx.runId, courtCase.id);
    if (own !== undefined) {
      open.push(courtCase);
      continue;
    }
    if (ruled.has(courtCase.id)) continue;
    const done = await Promise.all(
      earlier.map((runId) => ctx.checkpoints.load(runId, courtCase.id)),
    );
    if (!done.some((cp) => cp?.nextStep === 'done')) open.push(courtCase);
  }
  return open;
}

export interface DocketChoice {
  /** Most cases on the docket, after ordering. */
  readonly limit?: number | undefined;
  /** Sonar issue keys chosen by hand: only these, heard again even if already ruled. */
  readonly cases?: readonly string[] | undefined;
}

/** The chosen keys that are not open issues. */
export function unknownKeys(found: readonly Case[], keys: readonly string[]): string[] {
  const open = new Set(found.map((c) => c.sonarIssueKey));
  return keys.filter((key) => !open.has(key));
}

/** Stores the docket, then announces the run. Safe to repeat until run.started is in the log. */
export async function openDocket(
  ctx: CourtContext,
  storeRoot: string,
  { limit, cases }: DocketChoice,
): Promise<void> {
  const found = await ctx.ports.docket();
  const eligible =
    cases === undefined
      ? await openCases(ctx, storeRoot, found)
      : found.filter((c) => cases.includes(c.sonarIssueKey));
  const docket = bySeverity(eligible).slice(0, limit);
  for (const [docketIndex, courtCase] of docket.entries()) {
    await storeCase(ctx, courtCase, { docketIndex });
  }
  await ctx.journal.log({
    agent: 'bailiff',
    type: 'run.started',
    summary: `night court is in session: ${docket.length} case(s) on the docket`,
    // Every issue open now, heard or not: the watch tells new ones apart from these.
    data: { totalCases: docket.length, openIssues: found.map((c) => c.sonarIssueKey) },
  });
}
