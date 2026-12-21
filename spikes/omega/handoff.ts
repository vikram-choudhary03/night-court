/**
 * Spike 3: agent A (clerk) hands off to agent B (security-judge) with the reserved `omega_handoff` tool.
 *
 *   npx tsx spikes/omega/handoff.ts
 *
 * Run 1 lets `app.run` route the handoff. Run 2 passes `maxHandoffs: 0`, so the request is only
 * surfaced on `result.handoff` and B does not run.
 */
import {
  OMEGA_HANDOFF_TOOL_NAME,
  agent,
  createOmega,
  type JsonValue,
} from '@future-agi/omega-core';
import { banner, lastUserText, spikeModel } from './models.js';

const toolsOfferedToClerk: string[][] = [];

const fast = spikeModel('fast', (request) => {
  toolsOfferedToClerk.push(request.tools.map((t) => t.name));
  return {
    content: '',
    toolCalls: [
      {
        id: `call_${toolsOfferedToClerk.length}`,
        name: OMEGA_HANDOFF_TOOL_NAME,
        arguments: {
          agent: 'security-judge',
          reason: 'Security hotspot needs a security ruling.',
          payload: { caseId: 'AZ-0003', rule: 'typescript:S5332' },
        },
      },
    ],
  };
});
const strong = spikeModel('strong', (request) => {
  const userText = lastUserText(request);
  return `security-judge ruling on: ${userText.slice(0, 80)}`;
});

const clerk = agent({
  id: 'clerk',
  name: 'Court clerk',
  description: 'Files cases and routes them.',
  instructions:
    'You never rule on cases yourself. Always hand the case to security-judge with omega_handoff.',
  model: fast.id,
  tools: [],
  handoffs: ['security-judge'],
});
const securityJudge = agent({
  id: 'security-judge',
  name: 'Security judge',
  description: 'Rules on security issues.',
  instructions: 'Give a one-sentence ruling on the case you were handed.',
  model: strong.id,
  tools: [],
});

const app = createOmega({
  agents: [clerk, securityJudge],
  providers: [fast.provider, strong.provider],
});

banner('handoff', [fast, strong]);
const input = 'Case AZ-0003: typescript:S5332 clear-text HTTP URL in src/client.ts.';

const routed = await app.run('clerk', input);
console.log('run 1 (routed):');
console.log(`  tools offered to clerk: [${(toolsOfferedToClerk[0] ?? []).join(', ')}]`);
console.log(`  final agentId: ${routed.agentId}`);
console.log(`  content: ${JSON.stringify(routed.content)}`);
const chain: JsonValue | undefined = routed.metadata?.['handoffChain'];
console.log(`  metadata.handoffChain: ${JSON.stringify(chain)}`);

const surfaced = await app.run('clerk', input, { maxHandoffs: 0 });
console.log('run 2 (maxHandoffs: 0):');
console.log(`  final agentId: ${surfaced.agentId}`);
console.log(`  result.handoff: ${JSON.stringify(surfaced.handoff)}`);
