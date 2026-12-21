import { describe, expect, it } from 'vitest';
import { CASE_STEPS, CaseSchema, CaseStepSchema, nextCaseStep } from './case.js';

const validCase = {
  id: 'case-17',
  sonarIssueKey: 'AZ-issue-17',
  rule: 'python:S4790',
  severity: 'MEDIUM',
  file: 'src/streamlink/utils/cache.py',
  line: 42,
  message: 'Make sure this weak hash algorithm is not used in a sensitive context here.',
  tags: ['former-hotspot', 'cwe'],
  status: 'open',
};

describe('CaseSchema', () => {
  it('accepts a valid case', () => {
    expect(CaseSchema.parse(validCase)).toEqual(validCase);
  });

  it('accepts a case without a line (file-level issue)', () => {
    const { line: _line, ...noLine } = validCase;
    expect(CaseSchema.safeParse(noLine).success).toBe(true);
  });

  it.each([
    ['unknown severity', { severity: 'CRITICAL' }],
    ['unknown status', { status: 'ruled' }],
    ['empty issue key', { sonarIssueKey: '' }],
    ['non-positive line', { line: 0 }],
    ['fractional line', { line: 1.5 }],
    ['tags not an array', { tags: 'cwe' }],
  ])('rejects %s', (_label, patch) => {
    expect(CaseSchema.safeParse({ ...validCase, ...patch }).success).toBe(false);
  });
});

describe('CaseStep', () => {
  it('lists the steps in workflow order', () => {
    expect(CASE_STEPS).toEqual([
      'intake',
      'investigate',
      'argue',
      'judge',
      'fix',
      'verify',
      'done',
    ]);
  });

  it('rejects unknown steps', () => {
    expect(CaseStepSchema.safeParse('appeal').success).toBe(false);
  });

  it('advances to the next step and stays at done', () => {
    expect(nextCaseStep('intake')).toBe('investigate');
    expect(nextCaseStep('verify')).toBe('done');
    expect(nextCaseStep('done')).toBe('done');
  });
});
