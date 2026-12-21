/** Builds the Omega model for an agent role from environment-driven config. */
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  type ModelProvider,
} from '@future-agi/omega-core';
import { modelIdFor, type AgentRole, type ModelConfig } from './config.js';
import { createMockModel, type MockScript } from './mock.js';

export { AGENT_ROLES, loadModelConfig, mockModelConfig, modelIdFor } from './config.js';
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
}

export interface CreateModelOptions {
  /** Scripted replies, used only when the provider is `mock`. */
  readonly mockScript?: MockScript;
  readonly maxTokens?: number;
}

export function createModel(
  role: AgentRole,
  config: ModelConfig,
  opts: CreateModelOptions = {},
): RoleModel {
  if (config.provider === 'mock') return createMockModel(opts.mockScript, role);

  const modelName = modelIdFor(role, config);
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
    return { provider, id, modelName, role };
  }
  const provider = new ChatCompletionsCompatibleProvider({
    id,
    model: modelName,
    baseUrl: config.baseUrl ?? '',
    token: () => apiKey,
    defaultMaxOutputTokens: maxTokens,
  });
  return { provider, id, modelName, role };
}
