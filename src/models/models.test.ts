import { describe, expect, it } from 'vitest';
import {
  AGENT_ROLES,
  createMockModel,
  createModel,
  defaultMockAnswer,
  lastUserText,
  loadModelConfig,
  mockModelConfig,
  modelIdFor,
  type AgentRole,
} from './index.js';

const FAKE = 'test-not-a-real-value';

describe('loadModelConfig', () => {
  it('defaults to anthropic with haiku/sonnet', () => {
    const c = loadModelConfig({ ANTHROPIC_API_KEY: FAKE });
    expect(c.provider).toBe('anthropic');
    expect(c.fast).toBe('claude-haiku-5-5');
    expect(c.strong).toBe('claude-sonnet-5-5');
  });

  it('prefers MODEL_API_KEY and ignores empty values', () => {
    const c = loadModelConfig({ MODEL_API_KEY: FAKE, ANTHROPIC_API_KEY: '', MODEL_FAST: ' ' });
    expect(c.apiKey).toBe(FAKE);
    expect(c.fast).toBe('claude-haiku-5-5');
  });

  it('names the missing variable without printing values', () => {
    expect(() => loadModelConfig({})).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => loadModelConfig({ MODEL_PROVIDER: 'openai-compatible' })).toThrow(
      /MODEL_BASE_URL/,
    );
    const base = { MODEL_PROVIDER: 'openai-compatible', MODEL_BASE_URL: 'https://x.example/v1' };
    expect(() => loadModelConfig(base)).toThrow(/MODEL_API_KEY/);
    expect(() => loadModelConfig({ ...base, MODEL_API_KEY: FAKE })).toThrow(/MODEL_FAST/);
    expect(() => loadModelConfig({ ...base, MODEL_API_KEY: FAKE, MODEL_FAST: 'a' })).toThrow(
      /MODEL_STRONG/,
    );
  });

  it('rejects bad values by name only', () => {
    try {
      loadModelConfig({ MODEL_PROVIDER: 'nope', MODEL_API_KEY: FAKE });
      expect.unreachable();
    } catch (error) {
      const message = String(error);
      expect(message).toContain('MODEL_PROVIDER');
      expect(message).not.toContain(FAKE);
    }
    expect(() => loadModelConfig({ MODEL_PROVIDER: 'mock', MODEL_BASE_URL: 'not a url' })).toThrow(
      /MODEL_BASE_URL/,
    );
  });

  it('loads openai-compatible and mock without a key', () => {
    const c = loadModelConfig({
      MODEL_PROVIDER: 'openai-compatible',
      MODEL_BASE_URL: 'https://x.example/v1',
      MODEL_API_KEY: FAKE,
      MODEL_FAST: 'f',
      MODEL_STRONG: 's',
    });
    expect(c.baseUrl).toBe('https://x.example/v1');
    expect(mockModelConfig().provider).toBe('mock');
  });
});

describe('modelIdFor', () => {
  const config = loadModelConfig({ ANTHROPIC_API_KEY: FAKE, MODEL_JUDGE: 'big', MODEL_CLERK: 'c' });

  it('maps roles to tiers and honours overrides', () => {
    const expected: Record<AgentRole, string> = {
      investigator: 'claude-haiku-5-5',
      prosecutor: 'claude-sonnet-5-5',
      defender: 'claude-sonnet-5-5',
      judge: 'big',
      clerk: 'c',
      reporter: 'claude-haiku-5-5',
    };
    for (const role of AGENT_ROLES) expect(modelIdFor(role, config)).toBe(expected[role]);
  });
});

describe('createModel', () => {
  it('builds an anthropic provider without leaking the key', () => {
    const config = loadModelConfig({
      ANTHROPIC_API_KEY: FAKE,
      MODEL_BASE_URL: 'https://p.example',
    });
    const m = createModel('prosecutor', config);
    expect(m.id).toBe('nc-prosecutor');
    expect(m.modelName).toBe('claude-sonnet-5-5');
    expect(JSON.stringify(m)).not.toContain(FAKE);
  });

  it('builds an openai-compatible provider', () => {
    const config = loadModelConfig({
      MODEL_PROVIDER: 'openai-compatible',
      MODEL_BASE_URL: 'https://x.example/v1',
      MODEL_API_KEY: FAKE,
      MODEL_FAST: 'gemini-fast',
      MODEL_STRONG: 'gemini-strong',
    });
    const m = createModel('clerk', config, { maxTokens: 256 });
    expect(m.modelName).toBe('gemini-fast');
    expect(JSON.stringify(m)).not.toContain(FAKE);
  });

  it('returns the mock for MODEL_PROVIDER=mock', async () => {
    const m = createModel('judge', mockModelConfig(), {
      mockScript: { judge: (prompt) => `echo:${prompt}` },
    });
    expect(m.id).toBe('nc-mock-judge');
    const reply = await m.provider.generate({
      agent: { name: 'a', model: m.id },
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      modalities: ['text'],
    } as never);
    expect(reply.content).toBe('echo:hi');
  });
});

describe('createMockModel', () => {
  const ask = (m: ReturnType<typeof createMockModel>, content: unknown) =>
    m.provider.generate({
      agent: { name: 'a', model: m.id },
      messages: [{ role: 'user', content }],
      tools: [],
      modalities: ['text'],
    } as never);

  it('defaults to canned JSON', async () => {
    const reply = await ask(createMockModel(undefined, 'defender'), 'x');
    expect(JSON.parse(String(reply.content))).toEqual(JSON.parse(defaultMockAnswer('defender')));
  });

  it('uses the scripted responder and joins text parts', async () => {
    const m = createMockModel(
      { clerk: (p) => ({ content: '', toolCalls: [{ id: '1', name: 't', arguments: { p } }] }) },
      'clerk',
    );
    const reply = await ask(m, [
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
    ]);
    expect(reply.toolCalls?.[0]?.arguments).toEqual({ p: 'ab' });
  });

  it('lastUserText handles no user message', () => {
    expect(lastUserText({ messages: [] })).toBe('');
  });
});
