/** What each step of one case does. Every function is safe to run again after a crash. */
import {
  ArgumentSchema,
  RulingSchema,
  type Argument,
  type Case,
  type CaseFile,
  type CaseStatus,
  type CaseStep,
  type EvidenceItem,
  type FixAttempt,
  type Ruling,
} from '../contracts/index.js';
import type { CourtAgents, LogFn } from '../agents/index.js';
import type { CourtEventInput } from '../log/index.js';
import { PrecedentWriteBlockedError } from '../precedents/index.js';
import {
  DEFAULT_MAX_APPEALS,
  verify,
  type FixerPort,
  type VerifyStatus,
} from '../verifier/index.js';
import { CourtKilled, type CourtContext } from './types.js';

const CASE_STATUS: Readonly<Record<VerifyStatus, CaseStatus>> = {
  merged: 'fixed',
  already_merged: 'fixed',
  closed: 'closed',
  hung_jury: 'hung_jury',
};

export interface CaseSession {
  readonly ctx: CourtContext;
  readonly courtCase: Case;
  readonly agents: CourtAgents;
}

function required<T>(value: T | undefined, what: string, caseId: string): T {
  if (value === undefined) throw new Error(`case ${caseId} has no stored ${what}`);
  return value;
}

export async function setStatus(
  ctx: CourtContext,
  courtCase: Case,
  status: CaseStatus,
): Promise<void> {
  await ctx.cases.saveCase(ctx.runId, { ...courtCase, status });
}

/**
 * The log the agents write to. A ruling is saved before it is announced, so a re-run finds it and
 * never asks the judge twice, and it gains the `rule` the live view and minutes read.
 */
export function agentLog(ctx: CourtContext, rule: string): LogFn {
  return async (event) => {
    if (event.type !== 'ruling') return ctx.journal.log(event);
    const ruling = RulingSchema.parse(event.data);
    await ctx.cases.saveRuling(ctx.runId, ruling);
    return ctx.journal.log(rulingEvent(rule, ruling, event.summary));
  };
}

function rulingEvent(rule: string, ruling: Ruling, summary: string): CourtEventInput {
  return {
    agent: 'judge',
    caseId: ruling.caseId,
    step: 'judge',
    type: 'ruling',
    summary,
    data: { ...ruling, rule },
  };
}

function completed(
  agent: CourtEventInput['agent'],
  caseId: string,
  step: CaseStep,
  summary: string,
  data?: Record<string, unknown>,
): CourtEventInput {
  return { agent, caseId, step, type: 'step.completed', summary, ...(data ? { data } : {}) };
}

export async function intake({ ctx, courtCase }: CaseSession): Promise<void> {
  const { id: caseId, rule, file, severity } = courtCase;
  await ctx.journal.log({
    agent: 'bailiff',
    caseId,
    step: 'intake',
    type: 'case.opened',
    summary: `${severity} ${rule} in ${file}`,
    data: { rule, file, severity },
  });
  await setStatus(ctx, courtCase, 'in_progress');
  await ctx.journal.log(completed('bailiff', caseId, 'intake', 'case opened'));
}

export async function investigate({ ctx, courtCase, agents }: CaseSession): Promise<void> {
  // Saved but not yet marked done when the court died: do not pay for the same report again.
  if ((await ctx.cases.loadCaseFile(ctx.runId, courtCase.id)) !== undefined) return;
  await ctx.cases.saveCaseFile(ctx.runId, await agents.investigate(courtCase));
}

async function caseFileOf({ ctx, courtCase }: CaseSession): Promise<CaseFile> {
  const file = await ctx.cases.loadCaseFile(ctx.runId, courtCase.id);
  return required(file, 'case file', courtCase.id);
}

/** One side's argument: the stored one if the side already spoke, else a new one. */
export async function argue(session: CaseSession, side: Argument['side']): Promise<Argument> {
  const { ctx, courtCase, agents } = session;
  const stored = await ctx.cases.loadArguments(ctx.runId, courtCase.id);
  const existing = stored.find((a) => a.side === side);
  if (existing !== undefined) return existing;
  const file = await caseFileOf(session);
  const argument = await (side === 'prosecution' ? agents.prosecute(file) : agents.defend(file));
  await ctx.cases.saveArgument(ctx.runId, argument);
  return argument;
}

async function recordPrecedent({ ctx, courtCase }: CaseSession, ruling: Ruling): Promise<void> {
  try {
    await ctx.ports.precedents.record(ruling, courtCase);
  } catch (error) {
    if (!(error instanceof PrecedentWriteBlockedError)) throw error;
    await ctx.journal.log(completed('clerk', courtCase.id, 'judge', error.message));
  }
}

/** Rules on the case. A SAFE or UNSURE ruling ends here, in the human queue: nothing is marked safe. */
export async function judge(
  session: CaseSession,
  prosecution: unknown,
  defense: unknown,
): Promise<Ruling> {
  const { ctx, courtCase, agents } = session;
  const caseId = courtCase.id;
  let ruling = await ctx.cases.loadRuling(ctx.runId, caseId);
  if (ruling === undefined) {
    const precedents = await ctx.ports.precedents.findSimilar({
      rule: courtCase.rule,
      message: courtCase.message,
    });
    ruling = await agents.judge(
      await caseFileOf(session),
      ArgumentSchema.parse(prosecution),
      ArgumentSchema.parse(defense),
      precedents,
    );
    await ctx.cases.saveRuling(ctx.runId, ruling);
  }
  const summary = `${ruling.verdict} (${ruling.confidence}): ${ruling.pattern}`;
  await ctx.journal.log(rulingEvent(courtCase.rule, ruling, summary));
  await ctx.journal.log(completed('judge', caseId, 'judge', `ruled ${ruling.verdict}`));
  await recordPrecedent(session, ruling);
  if (ruling.verdict !== 'EXPLOITABLE') {
    await setStatus(ctx, courtCase, 'needs_human');
    await ctx.journal.log(
      completed('clerk', caseId, 'done', `${ruling.verdict}: queued for a human`, {
        status: 'needs_human',
      }),
    );
  }
  return ruling;
}

async function attemptFix(
  { ctx, courtCase }: CaseSession,
  attempt: number,
  appealEvidence?: readonly EvidenceItem[],
): Promise<FixAttempt> {
  const ruling = required(
    await ctx.cases.loadRuling(ctx.runId, courtCase.id),
    'ruling',
    courtCase.id,
  );
  const appeal = appealEvidence?.map((item) => item.summary).join('\n');
  const result = await ctx.fixLock(() =>
    ctx.ports.fix(
      {
        case: courtCase,
        ruling,
        attempt,
        // An empty list is still an appeal: a gate can fail (coverage) without listing any issue.
        ...(appeal === undefined
          ? {}
          : {
              appealEvidence: appeal || 'The quality gate failed; SonarQube listed no new issues.',
            }),
      },
      { runId: ctx.runId, caseId: courtCase.id, log: (event) => ctx.journal.log(event) },
    ),
  );
  await ctx.cases.saveFixAttempt(ctx.runId, courtCase.id, result);
  return result;
}

export async function fixCase(session: CaseSession): Promise<void> {
  const { ctx, courtCase } = session;
  const caseId = courtCase.id;
  const attempts = await ctx.cases.loadFixAttempts(ctx.runId, caseId);
  if (attempts.length === 0) {
    await ctx.journal.log({
      agent: 'fixer',
      caseId,
      step: 'fix',
      type: 'step.started',
      summary: 'fixer started',
    });
    await attemptFix(session, 1);
  }
  await ctx.journal.log(completed('fixer', caseId, 'fix', 'fix attempted'));
}

/** Judges the fix by its quality gate. Anything that goes wrong ends as a hung jury, never a merge. */
export async function verifyCase(session: CaseSession): Promise<void> {
  const { ctx, courtCase } = session;
  const caseId = courtCase.id;
  const attempts = await ctx.cases.loadFixAttempts(ctx.runId, caseId);
  const latest = required(attempts.at(-1), 'fix attempt', caseId);
  const ruling = required(await ctx.cases.loadRuling(ctx.runId, caseId), 'ruling', caseId);
  const fixer: FixerPort = {
    fix: (_case, _ruling, attempt, evidence) => attemptFix(session, attempt, evidence),
  };
  const logged: Promise<void>[] = [];
  const { sonar, gh, projectKey, sleep } = ctx.ports.verifier;
  let status: VerifyStatus;
  let reason: string;
  try {
    ({ status, reason } = await verify(
      { case: courtCase, ruling, fixAttempt: latest },
      {
        sonar,
        gh,
        fixer,
        projectKey,
        sleep,
        runId: ctx.runId,
        now: () => ctx.now().getTime(),
        emit: (event) => logged.push(ctx.journal.log(event)),
        // Appeals made before a crash still count.
        maxAppeals: Math.max(0, DEFAULT_MAX_APPEALS - (latest.attempt - 1)),
      },
    ));
  } catch (error) {
    if (error instanceof CourtKilled) throw error;
    status = 'hung_jury';
    reason = error instanceof Error ? error.message : String(error);
    logged.push(
      ctx.journal.log({
        agent: 'verifier',
        caseId,
        step: 'verify',
        type: 'hung_jury',
        summary: `hung jury: verification failed (${reason}); no merge, case goes to the human queue`,
        data: { reason },
      }),
    );
  }
  await Promise.all(logged);
  await setStatus(ctx, courtCase, CASE_STATUS[status]);
  await ctx.journal.log(
    completed('clerk', caseId, 'done', `case ended: ${status} (${reason})`, {
      status: CASE_STATUS[status],
    }),
  );
}
