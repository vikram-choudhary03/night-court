/**
 * Spike 2: one superstep runs two agents in parallel, and a join step receives both outputs.
 *
 *   npx tsx spikes/omega/parallel-branch.ts
 *
 * The graph fans out from the input to `prosecutor` and `defender` (same superstep, started together),
 * then fans in to `judge`, whose default edge input joins both predecessors' outputs.
 */
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  agent,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  workflowEdge,
} from '@future-agi/omega-core';
import { banner, lastUserText, modelMode, sleep, spikeModel } from './models.js';

const MOCK_LATENCY_MS = 400;

const fast = spikeModel('fast', async (request) => {
  await sleep(MOCK_LATENCY_MS); // so overlap is visible in the mock run
  return request.agent.id === 'prosecutor'
    ? 'The hard-coded password is reachable from production config.'
    : 'The value is a placeholder replaced at deploy time.';
});
const strong = spikeModel('strong', (request) => {
  const text = lastUserText(request);
  return `Judge saw ${text.length} chars containing both briefs: prosecutor=${text.includes('reachable')} defender=${text.includes('placeholder')}`;
});

const prosecutor = agent({
  id: 'prosecutor',
  name: 'Prosecutor',
  instructions: 'In one sentence, argue that the SonarQube issue is a real vulnerability.',
  model: fast.id,
  tools: [],
});
const defender = agent({
  id: 'defender',
  name: 'Defender',
  instructions: 'In one sentence, argue that the SonarQube issue is a false positive.',
  model: fast.id,
  tools: [],
});
const judge = agent({
  id: 'judge',
  name: 'Judge',
  instructions: 'You receive both briefs. In one sentence, rule for one side.',
  model: strong.id,
  tools: [],
});

const { workflow } = defineWorkflow({
  id: 'spike-parallel-branch',
  name: 'Spike parallel branch',
  steps: [
    inputStep('input'),
    agentStep('prosecutor', prosecutor),
    agentStep('defender', defender),
    agentStep('judge', judge),
    outputStep('final', { inputFrom: 'nodes.judge.content' }),
  ],
  edges: [
    workflowEdge('input', 'prosecutor'),
    workflowEdge('input', 'defender'),
    workflowEdge('prosecutor', 'judge'),
    workflowEdge('defender', 'judge'),
    workflowEdge('judge', 'final'),
  ],
});

const runtime = new OmegaRuntime({
  providers: new ProviderRegistry().register(fast.provider).register(strong.provider),
});
const runner = new AgentWorkflowRunner({
  runtime,
  agents: [prosecutor.spec, defender.spec, judge.spec],
  onEvent: (event) => {
    if (event.kind === 'workflow.superstep.started') {
      console.log(
        `  superstep ${event.superstep ?? '?'} starts [${(event.currentNodeIds ?? []).join(',')}]`,
      );
    }
  },
});

banner('parallel-branch', [fast, strong]);
const started = Date.now();
const result = await runner.run(workflow, {
  input: 'Case AZ-0002: typescript:S2068 hard-coded password in src/config.ts line 12.',
});
const elapsed = Date.now() - started;

const step = (id: string) => {
  const found = result.steps.find((s) => s.nodeId === id);
  if (found === undefined) throw new Error(`step ${id} missing`);
  return found;
};
const p = step('prosecutor');
const d = step('defender');
const ms = (iso: string): number => Date.parse(iso);
const overlap = ms(p.startedAt) < ms(d.endedAt) && ms(d.startedAt) < ms(p.endedAt);

console.log(`status: ${result.status}, supersteps: ${result.supersteps}, wall time: ${elapsed} ms`);
for (const s of [p, d]) {
  console.log(
    `  ${s.nodeId}: superstep=${s.superstep} ${s.startedAt.slice(11)} -> ${s.endedAt.slice(11)}`,
  );
}
console.log(`prosecutor and defender in the same superstep: ${p.superstep === d.superstep}`);
console.log(`their run windows overlap (ran concurrently): ${overlap}`);
if (modelMode === 'mock-functionModel') {
  console.log(
    `two ${MOCK_LATENCY_MS} ms calls finished in ${elapsed} ms total (serial would be >= ${2 * MOCK_LATENCY_MS})`,
  );
}
console.log(`judge's default join input: ${JSON.stringify(step('judge').input).slice(0, 400)}`);
console.log(`output: ${JSON.stringify(result.output)}`);
