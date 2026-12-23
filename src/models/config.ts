/**
 * Model configuration, read from the environment. Agents never name a provider; they ask for a role.
 * Key values are never included in error messages.
 */
import { z } from 'zod';

export const AGENT_ROLES = [
  'investigator',
  'prosecutor',
  'defender',
  'judge',
  'clerk',
  'reporter',
] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];

export const MODEL_PROVIDERS = ['anthropic', 'openai-compatible', 'mock'] as const;
export type ModelProviderName = (typeof MODEL_PROVIDERS)[number];

const DEFAULT_FAST = 'claude-haiku-5-5';
const DEFAULT_STRONG = 'claude-sonnet-5-5';

const FAST_ROLES: ReadonlySet<AgentRole> = new Set(['investigator', 'clerk', 'reporter']);

const OVERRIDE_VARS: Readonly<Record<AgentRole, string>> = {
  investigator: 'MODEL_INVESTIGATOR',
  prosecutor: 'MODEL_PROSECUTOR',
  defender: 'MODEL_DEFENDER',
  judge: 'MODEL_JUDGE',
  clerk: 'MODEL_CLERK',
  reporter: 'MODEL_REPORTER',
};

const optional = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const EnvSchema = z.object({
  MODEL_PROVIDER: optional.pipe(z.enum(MODEL_PROVIDERS).optional()),
  MODEL_BASE_URL: optional.pipe(z.url().optional()),
  MODEL_API_KEY: optional,
  ANTHROPIC_API_KEY: optional,
  MODEL_FAST: optional,
  MODEL_STRONG: optional,
  MODEL_INVESTIGATOR: optional,
  MODEL_PROSECUTOR: optional,
  MODEL_DEFENDER: optional,
  MODEL_JUDGE: optional,
  MODEL_CLERK: optional,
  MODEL_REPORTER: optional,
  MODEL_FALLBACK: optional,
  MODEL_INVESTIGATOR_FALLBACK: optional,
  MODEL_PROSECUTOR_FALLBACK: optional,
  MODEL_DEFENDER_FALLBACK: optional,
  MODEL_JUDGE_FALLBACK: optional,
  MODEL_CLERK_FALLBACK: optional,
  MODEL_REPORTER_FALLBACK: optional,
});

export interface ModelConfig {
  readonly provider: ModelProviderName;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly fast: string;
  readonly strong: string;
  readonly overrides: Readonly<Partial<Record<AgentRole, string>>>;
  /** Models tried in order when a role's own model refuses (same provider). */
  readonly fallback?: readonly string[] | undefined;
  /** Per role; replaces `fallback` for that role. */
  readonly roleFallbacks?: Readonly<Partial<Record<AgentRole, readonly string[]>>> | undefined;
}

function list(value: string | undefined): string[] | undefined {
  const items = value
    ?.split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return items?.length ? items : undefined;
}

function fallbacksOf(
  env: z.infer<typeof EnvSchema>,
): Pick<ModelConfig, 'fallback' | 'roleFallbacks'> {
  const roleFallbacks: Partial<Record<AgentRole, readonly string[]>> = {};
  for (const role of AGENT_ROLES) {
    const items = list(env[`${OVERRIDE_VARS[role]}_FALLBACK` as keyof typeof env]);
    if (items !== undefined) roleFallbacks[role] = items;
  }
  return { fallback: list(env.MODEL_FALLBACK), roleFallbacks };
}

function missing(name: string, why: string): Error {
  return new Error(`Missing environment variable ${name}: ${why}`);
}

/** Parse and validate model settings. Throws an error that names the variable, never its value. */
export function loadModelConfig(env: NodeJS.ProcessEnv = process.env): ModelConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`Invalid model environment variable(s): ${names.join(', ')}`);
  }
  const e = parsed.data;
  const provider = e.MODEL_PROVIDER ?? 'anthropic';
  const apiKey = e.MODEL_API_KEY ?? e.ANTHROPIC_API_KEY;

  const overrides: Partial<Record<AgentRole, string>> = {};
  for (const role of AGENT_ROLES) {
    const value = e[OVERRIDE_VARS[role] as keyof typeof e];
    if (value !== undefined) overrides[role] = value;
  }

  if (provider === 'anthropic') {
    if (apiKey === undefined) {
      throw missing('ANTHROPIC_API_KEY', 'the anthropic provider needs it (or MODEL_API_KEY)');
    }
    return {
      provider,
      apiKey,
      baseUrl: e.MODEL_BASE_URL,
      fast: e.MODEL_FAST ?? DEFAULT_FAST,
      strong: e.MODEL_STRONG ?? DEFAULT_STRONG,
      overrides,
      ...fallbacksOf(e),
    };
  }
  if (provider === 'openai-compatible') {
    if (e.MODEL_BASE_URL === undefined) {
      throw missing('MODEL_BASE_URL', 'the openai-compatible provider needs an endpoint');
    }
    if (apiKey === undefined) {
      throw missing('MODEL_API_KEY', 'the openai-compatible provider needs a key');
    }
    if (e.MODEL_FAST === undefined) throw missing('MODEL_FAST', 'there is no default model name');
    if (e.MODEL_STRONG === undefined) {
      throw missing('MODEL_STRONG', 'there is no default model name');
    }
    return {
      provider,
      baseUrl: e.MODEL_BASE_URL,
      apiKey,
      fast: e.MODEL_FAST,
      strong: e.MODEL_STRONG,
      overrides,
      ...fallbacksOf(e),
    };
  }
  return {
    provider,
    fast: e.MODEL_FAST ?? 'mock-fast',
    strong: e.MODEL_STRONG ?? 'mock-strong',
    overrides,
  };
}

/** A config for tests and `--mock-models` dry runs: no network, no key. */
export function mockModelConfig(): ModelConfig {
  return loadModelConfig({ MODEL_PROVIDER: 'mock' });
}

/** The model name for a role: its override, else FAST (investigator, clerk, reporter) or STRONG. */
export function modelIdFor(role: AgentRole, config: ModelConfig): string {
  return config.overrides[role] ?? (FAST_ROLES.has(role) ? config.fast : config.strong);
}

/** The role's model followed by its fallbacks, without repeats. */
export function modelChainFor(role: AgentRole, config: ModelConfig): string[] {
  const fallbacks = config.roleFallbacks?.[role] ?? config.fallback ?? [];
  return [...new Set([modelIdFor(role, config), ...fallbacks])];
}
