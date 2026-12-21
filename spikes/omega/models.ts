/**
 * Shared model setup for the Omega spikes.
 *
 * With ANTHROPIC_API_KEY set, agents run on Anthropic through `AnthropicMessagesProvider` (MODEL_FAST /
 * MODEL_STRONG). Without it, they run on `functionModel` from `@future-agi/omega-core/testing`, Omega's
 * keyless test double, so the workflow mechanics are still exercised. The key is only read at request
 * time through the provider's `token` resolver and is never written anywhere.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AnthropicMessagesProvider, type ModelProvider } from '@future-agi/omega-core';
import { functionModel, type ScriptedTurnFunction } from '@future-agi/omega-core/testing';
import { z } from 'zod';

const optionalNonEmpty = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const SpikeEnvSchema = z.object({
  ANTHROPIC_API_KEY: optionalNonEmpty,
  MODEL_FAST: optionalNonEmpty.transform((value) => value ?? 'claude-haiku-5-5'),
  MODEL_STRONG: optionalNonEmpty.transform((value) => value ?? 'claude-sonnet-5-5'),
});

export const spikeEnv = SpikeEnvSchema.parse(process.env);

export type ModelMode = 'live-anthropic' | 'mock-functionModel';

export const modelMode: ModelMode =
  spikeEnv.ANTHROPIC_API_KEY === undefined ? 'mock-functionModel' : 'live-anthropic';

export interface SpikeModel {
  readonly provider: ModelProvider;
  /** The id agents name in `model`. */
  readonly id: string;
  readonly mode: ModelMode;
  readonly modelName: string;
}

/**
 * A provider for one tier. `mock` answers when no key is set; it receives the request and returns the
 * reply (text, or a reply with tool calls).
 */
export function spikeModel(tier: 'fast' | 'strong', mock: ScriptedTurnFunction): SpikeModel {
  const modelName = tier === 'fast' ? spikeEnv.MODEL_FAST : spikeEnv.MODEL_STRONG;
  const id = `spike-${tier}`;
  if (modelMode === 'live-anthropic') {
    const provider = new AnthropicMessagesProvider({
      id,
      model: modelName,
      authMode: 'apiKey',
      // Resolved at egress from the environment; never stored.
      token: () => SpikeEnvSchema.parse(process.env).ANTHROPIC_API_KEY ?? '',
      maxTokens: 512,
    });
    return { provider, id, mode: modelMode, modelName };
  }
  return { provider: functionModel({ id, respond: mock }), id, mode: modelMode, modelName };
}

/** The last user message's text in a model request, for the mocks. */
export function lastUserText(request: Parameters<ScriptedTurnFunction>[0]): string {
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const message = request.messages[i];
    if (message?.role === 'user') {
      return typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => ('text' in part ? String(part.text) : '')).join('');
    }
  }
  return '';
}

/** A per-spike data directory under the git-ignored `.omega/`. */
export function spikeDataDir(name: string, options: { readonly reset?: boolean } = {}): string {
  const dir = resolve('.omega', 'spikes', name);
  if (options.reset === true) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const dataFile = (dir: string, file: string): string => join(dir, file);

export function banner(spike: string, models: readonly SpikeModel[]): void {
  const described = models.map((m) => `${m.id}=${m.modelName}`).join(', ');
  console.log(`[${spike}] model mode: ${modelMode} (${described})`);
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
