/** Builds the Omega model for an agent role from environment-driven config. */
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  type ModelProvider,
} from '@future-agi/omega-core';
import { modelChainFor, modelIdFor, type AgentRole, type ModelConfig } from './config.js';
import { createMockModel, type MockScript } from './mock.js';

export {
  AGENT_ROLES,
  loadModelConfig,
  mockModelConfig,
  modelChainFor,
  modelIdFor,
} from './config.js';
export {
  classifyModelError,
  MAX_RETRIES,
  ModelAvailability,
  ModelsExhaustedError,
  SHORT_DELAY_MS,
  withFallback,
  type Fallback,
} from './fallback.js';
export type { AgentRole, ModelConfig, ModelProviderName } from './config.js';
export { createMockModel, defaultMockAnswer, lastUserText } from './mock.js';
export type { MockReply, MockResponder, MockScript } from './mock.js';

/** What `agent({ model: m.id })` needs: register `provider` with the runtime under `id`. */
export interface RoleModel {
  readonly provider: ModelProvider;
  /** The id agents name in `model`. */
  readonly id: string;
  /** The provider's model name (never a key). */
  readonly modelName: string;
  readonly role: AgentRole;
  /** Model names to try, in order, when this one refuses. */
  readonly fallbacks?: readonly string[];
}

export interface CreateModelOptions {
  /** Scripted replies, used only when the provider is `mock`. */
  readonly mockScript?: MockScript;
  readonly maxTokens?: number;
  /** Build this model of the role's chain instead of its first one. */
  readonly modelName?: string | undefined;
}

export function createModel(
  role: AgentRole,
  config: ModelConfig,
  opts: CreateModelOptions = {},
): RoleModel {
  if (config.provider === 'mock') return createMockModel(opts.mockScript, role);

  const modelName = opts.modelName ?? modelIdFor(role, config);
  const fallbacks = modelChainFor(role, config).slice(1);
  const id = `nc-${role}`;
  const apiKey = config.apiKey ?? '';
  const maxTokens = opts.maxTokens ?? 1024;
  if (config.provider === 'anthropic') {
    const provider = new AnthropicMessagesProvider({
      id,
      model: modelName,
      authMode: 'apiKey',
      token: () => apiKey,
      maxTokens,
      ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    });
    return { provider, id, modelName, role, fallbacks };
  }
  const provider = new ChatCompletionsCompatibleProvider({
    id,
    model: modelName,
    baseUrl: config.baseUrl ?? '',
    token: () => apiKey,
    defaultMaxOutputTokens: maxTokens,
  });
  return { provider, id, modelName, role, fallbacks };
}
