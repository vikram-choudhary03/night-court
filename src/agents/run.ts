/** One agent call on Omega: run, account the cost, validate the JSON, retry once. */
import {
  agent,
  createOmega,
  type DefineAgentOptions,
  type ToolDefinition,
} from '@future-agi/omega-core';
import type { z } from 'zod';
import type { AgentName, CaseStep } from '../contracts/index.js';
import type { CourtEventInput } from '../log/index.js';
import type { AgentRole, RoleModel } from '../models/index.js';
import { repairPrompt } from './prompts.js';

/** Receives every court event, including one `cost` event per model run. */
export type LogFn = (event: CourtEventInput) => unknown;

export type ModelFactory = (role: AgentRole) => RoleModel;

export interface AgentCall<T> {
  readonly role: AgentRole & AgentName;
  readonly instructions: string;
  readonly prompt: string;
  /** Validates the parsed JSON reply. */
  readonly schema: z.ZodType<T>;
  readonly caseId: string;
  readonly step: CaseStep;
  readonly createModel: ModelFactory;
  readonly log: LogFn;
  readonly tools?: readonly ToolDefinition[];
  readonly maxTurns?: number;
  /** Lets the agent hand off to this agent id instead of answering. */
  readonly handoffTo?: string;
}

export type AgentOutcome<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'handoff'; readonly reason: string }
  | { readonly kind: 'invalid'; readonly problem: string };

export const MAX_ATTEMPTS = 2;

/** The outermost `{...}` of a reply, so code fences and stray prose do not matter. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function parseReply<T>(text: string, schema: z.ZodType<T>): AgentOutcome<T> {
  const json = extractJson(text);
  if (json === undefined) return { kind: 'invalid', problem: 'the reply holds no JSON object' };
  const parsed = schema.safeParse(json);
  if (parsed.success) return { kind: 'ok', value: parsed.data };
  const problem = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  return { kind: 'invalid', problem: problem.slice(0, 1000) };
}

async function runOnce<T>(call: AgentCall<T>, prompt: string): Promise<AgentOutcome<T>> {
  const model = call.createModel(call.role);
  const options: DefineAgentOptions = {
    id: call.role,
    name: call.role,
    instructions: call.instructions,
    model: model.id,
    tools: [...(call.tools ?? [])],
    ...(call.handoffTo === undefined ? {} : { handoffs: [call.handoffTo] }),
  };
  const agents = [agent(options)];
  // The target refuses `ask_agent`, so the counted handoff is the only way to reach it.
  if (call.handoffTo !== undefined) {
    agents.push(
      agent({
        id: call.handoffTo,
        name: call.handoffTo,
        instructions: 'Collect evidence.',
        model: model.id,
        tools: [],
        askPolicy: { from: 'none' },
      }),
    );
  }
  const app = createOmega({
    agents,
    providers: [model.provider],
    ...(call.maxTurns === undefined ? {} : { maxTurns: call.maxTurns }),
  });
  const output = await app.run(call.role, prompt, { maxHandoffs: 0 });

  await call.log({
    agent: call.role,
    caseId: call.caseId,
    step: call.step,
    type: 'cost',
    summary: `${call.role} used ${model.modelName}`,
    data: {
      model: model.modelName,
      inputTokens: output.usage?.inputTokens ?? 0,
      outputTokens: (output.usage?.outputTokens ?? 0) + (output.usage?.reasoningTokens ?? 0),
    },
  });

  if (call.handoffTo !== undefined && output.handoff?.toAgentId === call.handoffTo) {
    return { kind: 'handoff', reason: output.handoff.reason };
  }
  const text =
    typeof output.content === 'string'
      ? output.content
      : output.content.map((part) => ('text' in part ? String(part.text) : '')).join('');
  return parseReply(text, call.schema);
}

/** Runs the agent; an invalid reply gets exactly one retry that says what was wrong. */
export async function callAgent<T>(call: AgentCall<T>): Promise<AgentOutcome<T>> {
  let prompt = call.prompt;
  let outcome: AgentOutcome<T> = { kind: 'invalid', problem: 'no attempt made' };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    outcome = await runOnce(call, prompt);
    if (outcome.kind !== 'invalid') return outcome;
    prompt = repairPrompt(call.prompt, outcome.problem);
  }
  return outcome;
}
