import { describe, expect, it } from 'vitest';
import { FixAttemptSchema, PrecedentSchema, RulingSchema } from './ruling.js';

const validRuling = {
  caseId: 'case-17',
  verdict: 'SAFE',
  confidence: 0.91,
  reasoning: 'MD5 is only used as a cache key; no security decision depends on it.',
  citedPrecedents: ['P-3'],
};

describe('RulingSchema', () => {
  it('accepts a valid ruling', () => {
    expect(RulingSchema.parse(validRuling)).toEqual(validRuling);
  });

  it.each([0, 1])('accepts boundary confidence %s', (confidence) => {
    expect(RulingSchema.safeParse({ ...validRuling, confidence }).success).toBe(true);
  });

  it.each([
    ['confidence above 1', { confidence: 1.01 }],
    ['negative confidence', { confidence: -0.1 }],
    ['unknown verdict', { verdict: 'GUILTY' }],
    ['empty reasoning', { reasoning: '' }],
  ])('rejects %s', (_label, patch) => {
    expect(RulingSchema.safeParse({ ...validRuling, ...patch }).success).toBe(false);
  });
});

describe('FixAttemptSchema', () => {
  const attempt = { attempt: 1, branch: 'nightcourt/issue-AZ-17', outcome: 'pending' };

  it('accepts a new attempt without PR or session', () => {
    expect(FixAttemptSchema.parse(attempt)).toEqual(attempt);
  });

  it('accepts an attempt with PR number and Tirion session', () => {
    const full = { ...attempt, prNumber: 4, tirionSessionId: 'sess-1', outcome: 'pr_opened' };
    expect(FixAttemptSchema.parse(full)).toEqual(full);
  });

  it('rejects attempt 0 and unknown outcomes', () => {
    expect(FixAttemptSchema.safeParse({ ...attempt, attempt: 0 }).success).toBe(false);
    expect(FixAttemptSchema.safeParse({ ...attempt, outcome: 'merged' }).success).toBe(false);
  });
});

describe('PrecedentSchema', () => {
  const precedent = {
    id: 'P-8',
    ruleKey: 'python:S2245',
    pattern: 'random.choice used to pick a server',
    verdict: 'SAFE',
    status: 'pending',
  };

  it('accepts a pending precedent', () => {
    expect(PrecedentSchema.parse(precedent)).toEqual(precedent);
  });

  it('accepts a precedent that overrules another', () => {
    expect(PrecedentSchema.safeParse({ ...precedent, overrules: 'P-2' }).success).toBe(true);
  });

  it('rejects an unknown status', () => {
    expect(PrecedentSchema.safeParse({ ...precedent, status: 'draft' }).success).toBe(false);
  });
});
