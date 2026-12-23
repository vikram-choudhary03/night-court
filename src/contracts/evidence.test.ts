import { describe, expect, it } from 'vitest';
import { ArgumentSchema, CaseFileSchema } from './evidence.js';

const location = {
  file: 'src/streamlink/plugin/api/http_session.py',
  startLine: 10,
  endLine: 14,
  snippet: 'hashlib.md5(url.encode()).hexdigest()',
};

const validCaseFile = {
  caseId: 'case-17',
  flaggedCode: location,
  enclosingFunction: 'cache_key',
  callers: [{ ...location, startLine: 80, endLine: 80 }],
  dataSources: ['URL passed in by the plugin'],
  codeContext: 'production',
  ruleDescription: 'Weak hashing algorithms should not be used in a security context.',
  evidence: [
    { id: 'E1', kind: 'code', summary: 'MD5 builds a cache key', location },
    { id: 'E2', kind: 'rule', summary: 'python:S4790 description' },
  ],
};

describe('CaseFileSchema', () => {
  it('accepts a valid case file', () => {
    expect(CaseFileSchema.parse(validCaseFile)).toEqual(validCaseFile);
  });

  it('rejects an unknown code context', () => {
    expect(CaseFileSchema.safeParse({ ...validCaseFile, codeContext: 'prod' }).success).toBe(false);
  });

  it('rejects evidence of an unknown kind', () => {
    const evidence = [{ id: 'E1', kind: 'rumour', summary: 'heard it somewhere' }];
    expect(CaseFileSchema.safeParse({ ...validCaseFile, evidence }).success).toBe(false);
  });

  it('rejects a location whose end is before its start', () => {
    const flaggedCode = { ...location, startLine: 14, endLine: 10 };
    expect(CaseFileSchema.safeParse({ ...validCaseFile, flaggedCode }).success).toBe(false);
  });

  it('rejects a flagged location with a zero line', () => {
    const flaggedCode = { ...location, startLine: 0 };
    expect(CaseFileSchema.safeParse({ ...validCaseFile, flaggedCode }).success).toBe(false);
  });
});

describe('ArgumentSchema', () => {
  const prosecution = {
    caseId: 'case-17',
    side: 'prosecution',
    claims: ['The key is derived from attacker-controlled input.'],
    evidenceRefs: ['E1'],
    attackPath: 'Collide two URLs to poison the cache.',
  };

  it('accepts a concession only with a reason', () => {
    const { attackPath: _a, ...base } = prosecution;
    expect(ArgumentSchema.safeParse({ ...base, concedes: true }).success).toBe(false);
    const conceded = { ...base, concedes: true, reason: 'the string is a namespace id' };
    expect(ArgumentSchema.parse(conceded)).toEqual(conceded);
  });

  it('accepts a prosecution argument with an attack path', () => {
    expect(ArgumentSchema.parse(prosecution)).toEqual(prosecution);
  });

  it('accepts a defense argument without an attack path', () => {
    const { attackPath: _a, ...defense } = { ...prosecution, side: 'defense' };
    expect(ArgumentSchema.safeParse(defense).success).toBe(true);
  });

  it('rejects an argument with no claims', () => {
    expect(ArgumentSchema.safeParse({ ...prosecution, claims: [] }).success).toBe(false);
  });

  it('rejects an unknown side', () => {
    expect(ArgumentSchema.safeParse({ ...prosecution, side: 'jury' }).success).toBe(false);
  });
});
