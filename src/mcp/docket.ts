/** Reading the docket and hearing a case. */
import {
  hasFinished,
  readLatestRun,
  runNight,
  type CourtPorts,
  type NightOptions,
} from '../court/index.js';
import { findRunDir } from '../log/index.js';
import { oneLine } from '../reporter/index.js';
import { casesOf, openRun, scrub, type McpContext } from './context.js';
import { decisionOf } from './decisions.js';

/** Opt-in for real runs, on top of `confirm: true`: the client's configuration, not the agent. */
export const ALLOW_REAL_ENV = 'NIGHT_COURT_MCP_ALLOW_REAL_RUN';

export async function listDocket(ctx: McpContext, runId?: string) {
  const run = await openRun(ctx, runId);
  const cases = await Promise.all(
    (await casesOf(run)).map(async (c) => ({
      caseId: c.id,
      outcome: c.outcome,
      verdict: c.verdict,
      confidence: c.confidence,
      rule: c.rule,
      severity: c.severity,
      file: c.file,
      line: c.line,
      title: c.title,
      reasoning: oneLine(c.reasoning),
      ...(c.outcome === 'safe' && !run.mock
        ? { decision: decisionOf(await ctx.memory().findByCase(c.id)) }
        : {}),
    })),
  );
  return { runId: run.runId, mock: run.mock, cases: scrub(cases, ctx.env) };
}

export async function showCase(ctx: McpContext, caseId: string, runId?: string) {
  const run = await openRun(ctx, runId);
  const found = (await casesOf(run)).find((c) => c.id === caseId);
  if (found === undefined) throw new Error(`case ${caseId} is not in run ${run.runId}`);
  const { page: _page, ...view } = found;
  return { runId: run.runId, mock: run.mock, case: scrub(view, ctx.env) };
}

export interface RunCaseArgs {
  readonly mode: 'mock' | 'real';
  readonly confirm?: boolean | undefined;
  /** Hear only this case (case id or Sonar issue key). */
  readonly caseId?: string | undefined;
}

function assertRealAllowed(ctx: McpContext, confirm: boolean | undefined): void {
  if (ctx.env[ALLOW_REAL_ENV] !== 'true') {
    throw new Error(`a real run is off: the user must set ${ALLOW_REAL_ENV}=true for this server`);
  }
  if (confirm !== true) {
    throw new Error('a real run opens and merges pull requests; it needs confirm: true');
  }
}

/** The unfinished real run, if the latest run is one. A new run would orphan it. */
async function unfinishedRealRun(ctx: McpContext): Promise<string | undefined> {
  const latest = await readLatestRun(ctx.runsRoot);
  if (latest === undefined || latest.mock) return undefined;
  const dir = await findRunDir(ctx.runsRoot, latest.runId);
  return dir !== undefined && (await hasFinished(dir)) ? undefined : latest.runId;
}

function onlyCase(open: NightOptions['open'], wanted: string): NightOptions['open'] {
  return async (manifest) => {
    const opened = await open(manifest);
    const docket: CourtPorts['docket'] = async () =>
      (await opened.ports.docket()).filter((c) => c.id === wanted || c.sonarIssueKey === wanted);
    return { ...opened, ports: { ...opened.ports, docket } };
  };
}

/** Hears one case in a new run; an interrupted real run is resumed instead. */
export async function runCase(ctx: McpContext, args: RunCaseArgs) {
  const mock = args.mode === 'mock';
  if (!mock) assertRealAllowed(ctx, args.confirm);
  const unfinished = await unfinishedRealRun(ctx);
  if (unfinished !== undefined && args.caseId !== undefined) {
    throw new Error(
      `the real run ${unfinished} is unfinished; resume it first (run_case without case_id)`,
    );
  }
  const result = await runNight({
    runsRoot: ctx.runsRoot,
    // runNight itself refuses a mock run while a real one is unfinished.
    fresh: mock || unfinished === undefined,
    mock,
    limit: 1,
    open: args.caseId === undefined ? ctx.openPorts : onlyCase(ctx.openPorts, args.caseId),
  });
  const docket = await listDocket(ctx, result.runId);
  return { ...docket, mode: args.mode, resumed: unfinished !== undefined, result: result.status };
}
