import { describe, expect, it } from 'vitest';
import { liveConfig } from './models.js';

const compatible = {
  MODEL_PROVIDER: 'openai-compatible',
  MODEL_BASE_URL: 'https://models.example.invalid/v1',
  MODEL_API_KEY: 'test-key-not-real',
  MODEL_FAST: 'small',
  MODEL_STRONG: 'large',
};

describe('liveConfig', () => {
  it('uses whatever provider the court would use', () => {
    expect(liveConfig(compatible)).toMatchObject({ provider: 'openai-compatible', fast: 'small' });
    expect(liveConfig({ ANTHROPIC_API_KEY: 'test-key-not-real' })?.provider).toBe('anthropic');
  });

  it.each([{}, { MODEL_PROVIDER: 'mock' }, { ANTHROPIC_API_KEY: '  ' }])(
    'keeps the test double for %j',
    (env) => {
      expect(liveConfig(env)).toBeUndefined();
    },
  );
});
