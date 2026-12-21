/**
 * Spike 1: a crash-safe 4-step workflow.
 *
 *   npx tsx spikes/omega/checkpoint-resume.ts --reset --crash-after=2   # runs steps 1-2, then exits
 *   npx tsx spikes/omega/checkpoint-resume.ts                           # resumes at step 3
 *
 * Every `workflow.checkpointed` event is written to .omega/spikes/checkpoint-resume/checkpoint.json
 * atomically (temp file + rename). Each step appends one line per attempt to effects.jsonl with the
 * process id, so the second run can prove steps 1-2 were not run again.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agent,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStreamEvent,
} from '@future-agi/omega-core';
import { z } from 'zod';
import { banner, dataFile, lastUserText, spikeDataDir, spikeModel } from './models.js';

const ArgsSchema = z.object({
  crashAfter: z.number().int().min(1).max(3).optional(),
  reset: z.boolean(),
});
const crashArg = process.argv.find((arg) => arg.startsWith('--crash-after='));
const args = ArgsSchema.parse({
  crashAfter: crashArg === undefined ? undefined : Number(crashArg.split('=')[1]),
  reset: process.argv.includes('--reset'),
});

const dir = spikeDataDir('checkpoint-resume', { reset: args.reset });
const checkpointPath = dataFile(dir, 'checkpoint.json');
const effectsPath = dataFile(dir, 'effects.jsonl');

// ---- external data: the saved checkpoint and the effects log are validated with zod ----
const CheckpointFileSchema = z.object({
  workflowRunId: z.string().min(1),
  savedAt: z.string(),
  checkpoint: z.looseObject({
    id: z.string(),
    phase: z.enum(['after_superstep', 'waiting', 'failed', 'finished']),
    superstep: z.number().int(),
    createdAt: z.string(),
    completedNodeIds: z.array(z.string()),
    scheduledNodeIds: z.array(z.string()),
    matchedEdgeIds: z.array(z.string()),
    nextNodeIds: z.array(z.string()),
    state: z.record(z.string(), z.json()),
  }),
});
const EffectSchema = z.object({
  step: z.string(),
  attempt: z.number().int(),
  pid: z.number().int(),
  at: z.string(),
});
type Effect = z.infer<typeof EffectSchema>;

function readEffects(): Effect[] {
  if (!existsSync(effectsPath)) return [];
  return readFileSync(effectsPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => EffectSchema.parse(JSON.parse(line)));
}
function recordEffect(step: string): number {
  const attempt = readEffects().filter((e) => e.step === step).length + 1;
  const effect: Effect = { step, attempt, pid: process.pid, at: new Date().toISOString() };
  appendFileSync(effectsPath, `${JSON.stringify(effect)}\n`);
  return attempt;
}

// ---- the four steps: three tools and one agent ----
const CaseInput = z.object({ caseId: z.string() });

const fetchIssue = tool({
  name: 'fetch_issue',
  description: 'Step 1: fetch the issue (flaky: the first attempt ever fails, to exercise retry).',
  schema: CaseInput,
  execute: ({ caseId }) => {
    const attempt = recordEffect('step1');
    if (attempt === 1) throw new Error('simulated 503 from SonarQube');
    return { caseId, rule: 'typescript:S2068', file: 'src/config.ts' };
  },
});
const gatherEvidence = tool({
  name: 'gather_evidence',
  description: 'Step 2: gather evidence.',
  schema: CaseInput,
  execute: ({ caseId }) => {
    recordEffect('step2');
    return { caseId, evidence: ['line 12 assigns a literal to password'] };
  },
});
const deliberate = tool({
  name: 'deliberate',
  description: 'Step 3: deliberate.',
  schema: CaseInput,
  execute: ({ caseId }) => {
    recordEffect('step3');
    return { caseId, verdict: 'true positive' };
  },
});

const model = spikeModel('fast', (request) => {
  recordEffect('step4');
  return `Ruling: ${lastUserText(request)}`;
});
const clerk = agent({
  id: 'clerk',
  name: 'Court clerk',
  instructions: 'Write a one-sentence ruling from the facts you are given.',
  model: model.id,
  tools: [],
});

function workflow(): AgentWorkflow {
  return defineWorkflow({
    id: 'spike-checkpoint-resume',
    name: 'Spike checkpoint resume',
    steps: [
      inputStep('input'),
      toolStep('step1', 'fetch_issue', {
        arguments: { caseId: '{{input.caseId}}' },
        retry: { maxAttempts: 3, backoffMs: 50 },
      }),
      toolStep('step2', 'gather_evidence', { arguments: { caseId: '{{input.caseId}}' } }),
      toolStep('step3', 'deliberate', { arguments: { caseId: '{{input.caseId}}' } }),
      agentStep('step4', clerk, {
        input: 'Case {{input.caseId}} is a {{nodes.step3.content.verdict}}.',
      }),
      outputStep('final', { inputFrom: 'nodes.step4.content' }),
    ],
  }).workflow;
}

function saveCheckpoint(event: AgentWorkflowStreamEvent): void {
  if (event.kind !== 'workflow.checkpointed' || event.checkpoint === undefined) return;
  const checkpoint = event.checkpoint;
  const body = JSON.stringify({
    workflowRunId: event.workflowRunId,
    savedAt: new Date().toISOString(),
    checkpoint,
  });
  const tmp = `${checkpointPath}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, checkpointPath); // atomic on POSIX: a crash leaves the previous checkpoint intact
  console.log(
    `  checkpointed: phase=${checkpoint.phase} superstep=${checkpoint.superstep} ` +
      `completed=[${checkpoint.completedNodeIds.join(',')}] next=[${checkpoint.nextNodeIds.join(',')}]`,
  );
  const crashStep = args.crashAfter === undefined ? undefined : `step${args.crashAfter}`;
  if (crashStep !== undefined && checkpoint.completedNodeIds.includes(crashStep)) {
    console.log(`  --crash-after=${args.crashAfter}: exiting the process now (pid ${process.pid})`);
    process.exit(1);
  }
}

async function onEvent(event: AgentWorkflowStreamEvent): Promise<void> {
  if (event.kind === 'workflow.step.started') {
    console.log(`  step started: ${event.nodeId} (attempt ${event.attempt ?? 1})`);
  } else if (event.kind === 'workflow.step.retrying') {
    console.log(`  step retrying: ${event.nodeId} after error: ${event.error ?? ''}`);
  }
  saveCheckpoint(event);
}

function createRunner(): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const definition of [fetchIssue, gatherEvidence, deliberate]) tools.register(definition);
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model.provider),
  });
  // journal: false — tool steps are guarded by our own effects log here; see FINDINGS for the journal.
  return new AgentWorkflowRunner({ runtime, agents: [clerk.spec], onEvent, journal: false });
}

async function main(): Promise<void> {
  banner('checkpoint-resume', [model]);
  const runner = createRunner();
  const saved = existsSync(checkpointPath)
    ? CheckpointFileSchema.parse(JSON.parse(readFileSync(checkpointPath, 'utf8')))
    : undefined;

  if (saved !== undefined && saved.checkpoint.phase !== 'finished') {
    const checkpoint: AgentWorkflowCheckpoint = saved.checkpoint;
    console.log(
      `resuming run ${saved.workflowRunId} from superstep ${checkpoint.superstep}; ` +
        `next=[${checkpoint.nextNodeIds.join(',')}] (pid ${process.pid})`,
    );
    const input = checkpoint.state['input'] ?? null;
    const result = await runner.resume(
      workflow(),
      { input },
      { checkpoint, runId: saved.workflowRunId },
    );
    report(
      result.status,
      result.output,
      result.steps.map((s) => `${s.nodeId}@${s.superstep}`),
    );
    return;
  }
  if (saved !== undefined) {
    console.log('last run already finished; pass --reset to start over');
    return;
  }

  console.log(`fresh run (pid ${process.pid})`);
  const result = await runner.run(workflow(), { input: { caseId: 'AZ-0001' } });
  report(
    result.status,
    result.output,
    result.steps.map((s) => `${s.nodeId}@${s.superstep}`),
  );
}

function report(status: string, output: unknown, steps: readonly string[]): void {
  console.log(`status: ${status}`);
  console.log(`steps in result: ${steps.join(' ')}`);
  console.log(`output: ${JSON.stringify(output)}`);
  console.log('effects log (one line per step attempt, all processes):');
  for (const effect of readEffects()) {
    console.log(`  ${effect.step} attempt=${effect.attempt} pid=${effect.pid}`);
  }
}

await main();
