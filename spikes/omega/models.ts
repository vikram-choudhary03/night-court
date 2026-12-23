/**
 * Shared model setup for the Omega spikes.
 *
 * With a model provider configured (MODEL_PROVIDER or a key, read as the court reads them), agents run
 * on it through `src/models`. Otherwise they run on `functionModel` from
 * `@future-agi/omega-core/testing`, Omega's keyless test double, so the workflow mechanics are still
 * exercised.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ModelProvider } from '@future-agi/omega-core';
import { functionModel, type ScriptedTurnFunction } from '@future-agi/omega-core/testing';
import { createModel, loadModelConfig, type ModelConfig } from '../../src/models/index.js';

/** The real provider to use, or undefined for the test double. */
export function liveConfig(env: NodeJS.ProcessEnv): ModelConfig | undefined {
  const configured = ['MODEL_PROVIDER', 'MODEL_API_KEY', 'ANTHROPIC_API_KEY'].some((name) =>
    env[name]?.trim(),
  );
  if (!configured) return undefined;
  const config = loadModelConfig(env);
  return config.provider === 'mock' ? undefined : config;
}

const config = liveConfig(process.env);

export type ModelMode = `live-${string}` | 'mock-functionModel';

export const modelMode: ModelMode =
  config === undefined ? 'mock-functionModel' : `live-${config.provider}`;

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
  if (config !== undefined) {
    // The court's fast and strong tiers; room for models that reason before they answer.
    const role = tier === 'fast' ? 'investigator' : 'judge';
    const { provider, id, modelName } = createModel(role, config, { maxTokens: 4096 });
    return { provider, id, mode: modelMode, modelName };
  }
  const id = `spike-${tier}`;
  const modelName = tier === 'fast' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5';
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
