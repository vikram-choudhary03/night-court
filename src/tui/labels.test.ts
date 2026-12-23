import { describe, expect, it } from 'vitest';
import {
  isPaused,
  outcomeLabel,
  plainFailure,
  ruleTitle,
  severityShort,
  shortFile,
} from './labels.js';
import type { DocketEntry } from './state.js';

function entry(extra: Partial<DocketEntry> = {}): DocketEntry {
  return {
    caseId: 'a',
    rule: 'python:S4790',
    status: 'open',
    appeals: 0,
    transcript: [],
    ...extra,
  };
}

describe('labels', () => {
  it('names known rules in plain words and falls back to the key', () => {
    expect(ruleTitle('githubactions:S8541')).toBe('CI install runs package scripts');
    expect(ruleTitle('python:S9999')).toBe('python:S9999');
  });

  it('shortens files and severities', () => {
    expect(shortFile('src/streamlink/plugins/nimotv.py')).toBe('nimotv.py');
    expect(shortFile(undefined)).toBe('-');
    expect(severityShort('BLOCKER')).toBe('BLOCK');
    expect(severityShort('MEDIUM')).toBe('MED');
    expect(severityShort('ODD')).toBe('ODD');
    expect(severityShort(undefined)).toBe('-');
  });

  it('turns model and tool errors into a few plain words', () => {
    expect(plainFailure('429 RESOURCE_EXHAUSTED')).toBe('AI model daily limit reached');
    expect(plainFailure('503 high demand')).toBe('AI model busy');
    expect(plainFailure('step timed out after 60s')).toBe('step timed out');
    expect(plainFailure('boom\nstack')).toBe('boom');
    expect(plainFailure('x'.repeat(80))).toHaveLength(60);
  });

  it('tells a paused case from a judged one', () => {
    expect(isPaused(entry({ status: 'needs_human' }))).toBe(true);
    expect(isPaused(entry({ status: 'needs_human', verdict: 'SAFE' }))).toBe(false);
  });

  it.each<[Partial<DocketEntry>, string]>([
    [{ status: 'fixed', prNumber: 9 }, '✓ FIXED #9'],
    [{ status: 'fixed' }, '✓ FIXED'],
    [{ status: 'hung_jury' }, '✗ hung jury'],
    [{ status: 'needs_human' }, '‖ paused'],
    [{ status: 'needs_human', verdict: 'SAFE' }, '✓ SAFE'],
    [{ status: 'needs_human', verdict: 'UNSURE' }, '? UNSURE'],
    [{ status: 'closed', verdict: 'EXPLOITABLE' }, '! EXPLOITABLE'],
    [{ status: 'closed' }, 'closed'],
    [{ status: 'in_progress', verdict: 'EXPLOITABLE', step: 'judge' }, '! EXPLOITABLE'],
    [{ status: 'in_progress', verdict: 'EXPLOITABLE', step: 'fix' }, '… Tirion fixing'],
    [{ status: 'in_progress', step: 'verify' }, '… SonarQube gate'],
    [{ status: 'open' }, 'waiting'],
  ])('labels %o as %s', (extra, expected) => {
    expect(outcomeLabel(entry(extra))).toBe(expected);
  });
});
