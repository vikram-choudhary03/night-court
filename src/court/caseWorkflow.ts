/**
 * One case as an Omega workflow:
 *
 *   intake -> investigate -> (prosecute || defend) -> argue -> judge -> [EXPLOITABLE] fix -> verify
 *                                                               judge -> [SAFE | UNSURE] done
 *
 * The checkpoint in src/store is the source of truth: a resumed case runs the same graph, and every
 * step already finished is skipped.
 */
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
  type AgentWorkflow,
  type ToolDefinition,
} from '@future-agi/omega-core';
import { z } from 'zod';
import type { CaseStep, Ruling } from '../contracts/index.js';
import { stepKey } from '../store/index.js';
import {
  agentLog,
  argue,
  fixCase,
  intake,
  investigate,
  judge,
  verifyCase,
  type CaseSession,
} from './caseSteps.js';
import { advance, isPast } from './progress.js';
import type { CourtContext } from './types.js';

/** Runs a step's effect once per case, then moves the checkpoint to `next()`. */
async function stage(
  session: CaseSession,
  step: CaseStep,
  effect: () => Promise<void>,
  next: () => Promise<CaseStep> | CaseStep,
): Promise<void> {
  const { ctx, courtCase } = session;
  const caseId = courtCase.id;
  const key = stepKey(caseId, step, 1);
  const checkpoint = await ctx.checkpoints.load(ctx.runId, caseId);
  const past = checkpoint !== undefined && isPast(checkpoint.nextStep, step);
  if (past) return;
  if (!(await ctx.ledger.alreadyDone(key))) {
    await effect();
    await ctx.boundary?.(caseId, step, 'effect');
    await ctx.ledger.markStepDone(key);
  }
  await advance(ctx.checkpoints, ctx.runId, caseId, step, await next(), ctx.now);
  await ctx.boundary?.(caseId, step, 'checkpoint');
}

async function storedRuling({ ctx, courtCase }: CaseSession): Promise<Ruling | undefined> {
  return ctx.cases.loadRuling(ctx.runId, courtCase.id);
}

type Run = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** The steps of one case as tools, in the order the graph uses them. */
function stepRuns(session: CaseSession): Record<string, Run> {
  let prosecution: unknown;
  let defense: unknown;
  return {
    intake: async () => {
      await stage(
        session,
        'intake',
        () => intake(session),
        () => 'investigate',
      );
      return {};
    },
    investigate: async () => {
      await stage(
        session,
        'investigate',
        () => investigate(session),
        () => 'argue',
      );
      return {};
    },
    prosecute: async () => ({ ...(await argue(session, 'prosecution')) }),
    defend: async () => ({ ...(await argue(session, 'defense')) }),
    argue: async (input) => {
      ({ prosecution, defense } = input);
      await stage(
        session,
        'argue',
        async () => undefined,
        () => 'judge',
      );
      return { prosecution, defense };
    },
    judge: async (input) => {
      await stage(
        session,
        'judge',
        async () => {
          await judge(session, input['prosecution'], input['defense']);
        },
        async () => ((await storedRuling(session))?.verdict === 'EXPLOITABLE' ? 'fix' : 'done'),
      );
      return { verdict: (await storedRuling(session))?.verdict ?? 'UNSURE' };
    },
    fix: async () => {
      await stage(
        session,
        'fix',
        () => fixCase(session),
        () => 'verify',
      );
      return {};
    },
    verify: async () => {
      await stage(
        session,
        'verify',
        () => verifyCase(session),
        () => 'done',
      );
      return {};
    },
  };
}

const ARGUMENTS: Readonly<Record<string, Record<string, string>>> = {
  argue: {
    prosecution: '{{nodes.prosecute.content}}',
    defense: '{{nodes.defend.content}}',
  },
  judge: {
    prosecution: '{{nodes.argue.content.prosecution}}',
    defense: '{{nodes.argue.content.defense}}',
  },
};

const StepInputSchema = z.record(z.string(), z.unknown());
const toolName = (node: string): string => `case_${node}`;

function caseGraph(nodes: readonly string[]): AgentWorkflow {
  return defineWorkflow({
    id: 'night-court-case',
    name: 'Night court case',
    steps: [
      inputStep('input'),
      ...nodes.map((node) => toolStep(node, toolName(node), { arguments: ARGUMENTS[node] ?? {} })),
      outputStep('done', { inputFrom: 'nodes.judge.content' }),
    ],
    edges: [
      workflowEdge('input', 'intake'),
      workflowEdge('intake', 'investigate'),
      workflowEdge('investigate', 'prosecute'),
      workflowEdge('investigate', 'defend'),
      workflowEdge('prosecute', 'argue'),
      workflowEdge('defend', 'argue'),
      workflowEdge('argue', 'judge'),
      workflowEdge('judge', 'fix', {
        condition: { path: 'output.content.verdict', equals: 'EXPLOITABLE' },
      }),
      workflowEdge('judge', 'done', { kind: 'fallback' }),
      workflowEdge('fix', 'verify'),
      workflowEdge('verify', 'done'),
    ],
  }).workflow;
}

/** Runs (or resumes) one case to its end. Rethrows the first error a step raised. */
export async function runCase(ctx: CourtContext, caseId: string): Promise<void> {
  const checkpoint = await ctx.checkpoints.load(ctx.runId, caseId);
  const courtCase = await ctx.cases.loadCase(ctx.runId, caseId);
  if (courtCase === undefined) throw new Error(`case ${caseId} is not stored in run ${ctx.runId}`);
  if (checkpoint?.nextStep === 'done') return;

  const opened = ctx.journal.history.some((e) => e.type === 'case.opened' && e.caseId === caseId);
  if (opened) {
    const step = checkpoint?.nextStep ?? 'intake';
    await ctx.journal.log({
      agent: 'system',
      caseId,
      step,
      type: 'step.resumed',
      summary: `resuming at ${step}`,
    });
  }

  const agents = ctx.ports.createAgents(
    agentLog(ctx, courtCase.rule),
    (file) => ctx.cases.saveCaseFile(ctx.runId, file),
    ctx.models,
  );
  const session: CaseSession = { ctx, courtCase, agents };
  let failure: { error: unknown } | undefined;
  const registry = new ToolRegistry();
  const runs = stepRuns(session);
  for (const [node, run] of Object.entries(runs)) {
    const definition: ToolDefinition = tool({
      name: toolName(node),
      description: `night court step ${node}`,
      schema: StepInputSchema,
      execute: async (input) => {
        try {
          return (await run(input)) as never;
        } catch (error) {
          failure ??= { error };
          throw error;
        }
      },
    });
    registry.register(definition);
  }
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry }),
    journal: false,
  });
  const result = await runner.run(caseGraph(Object.keys(runs)), { input: { caseId } });
  if (failure !== undefined) throw failure.error;
  if (result.status !== 'succeeded') {
    throw new Error(`case workflow ended ${result.status}`);
  }
}
