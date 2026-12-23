import { describe, expect, it } from 'vitest';
import { hasRuleTitle, ruleTitle } from './ruleTitles.js';

describe('ruleTitle', () => {
  it('names known rules in plain words and falls back to the key', () => {
    expect(ruleTitle('python:S4790')).toBe('Weak hash (MD5/SHA-1)');
    expect(hasRuleTitle('python:S4790')).toBe(true);
    expect(ruleTitle('python:S9999')).toBe('python:S9999');
    expect(hasRuleTitle('python:S9999')).toBe(false);
  });
});
