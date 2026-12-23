import { describe, expect, it } from 'vitest';
import {
  COURT_EVENT_TYPES,
  CostDataSchema,
  CourtEventSchema,
  parseCourtEventLine,
} from './events.js';
import { CheckpointSchema } from './checkpoint.js';

const validEvent = {
  ts: '2026-12-22T01:42:07.000+05:30',
  runId: 'run-2026-12-22',
  caseId: 'case-17',
  step: 'judge',
  agent: 'judge',
  type: 'ruling',
  summary: 'Case #17 (python:S4790): SAFE, confidence 0.91',
  data: { verdict: 'SAFE' },
};

describe('CourtEventSchema', () => {
  it('accepts a valid event', () => {
    expect(CourtEventSchema.parse(validEvent)).toEqual(validEvent);
  });

  it('accepts a run-level event without case, step or data', () => {
    const runEvent = {
      ts: '2026-12-21T16:30:00Z',
      runId: 'run-1',
      agent: 'system',
      type: 'run.started',
      summary: 'Court is in session',
    };
    expect(CourtEventSchema.safeParse(runEvent).success).toBe(true);
  });

  it('has all 17 event types', () => {
    expect(COURT_EVENT_TYPES).toHaveLength(17);
    const costData = { model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 2 };
    for (const type of COURT_EVENT_TYPES) {
      const data = type === 'cost' ? costData : validEvent.data;
      expect(CourtEventSchema.safeParse({ ...validEvent, type, data }).success).toBe(true);
    }
  });

  it('rejects a cost event without valid token data', () => {
    expect(CourtEventSchema.safeParse({ ...validEvent, type: 'cost' }).success).toBe(false);
    const badCost = { model: 'm', inputTokens: -1, outputTokens: 0 };
    expect(CourtEventSchema.safeParse({ ...validEvent, type: 'cost', data: badCost }).success).toBe(
      false,
    );
  });

  it.each([
    ['a non-ISO timestamp', { ts: 'yesterday' }],
    ['an unknown type', { type: 'case.closed' }],
    ['an unknown agent', { agent: 'jury' }],
    ['an unknown step', { step: 'appeal' }],
  ])('rejects %s', (_label, patch) => {
    expect(CourtEventSchema.safeParse({ ...validEvent, ...patch }).success).toBe(false);
  });
});

describe('parseCourtEventLine', () => {
  it('parses a valid JSONL line', () => {
    expect(parseCourtEventLine(JSON.stringify(validEvent))).toEqual(validEvent);
  });

  it.each([
    ['blank', '   '],
    ['truncated', JSON.stringify(validEvent).slice(0, 30)],
    ['schema-invalid', JSON.stringify({ ...validEvent, type: 'nope' })],
  ])('returns undefined for a %s line', (_label, line) => {
    expect(parseCourtEventLine(line)).toBeUndefined();
  });
});

describe('CostDataSchema', () => {
  it('accepts token counts and rejects negatives', () => {
    const cost = { model: 'claude-haiku-5-5', inputTokens: 1200, outputTokens: 300 };
    expect(CostDataSchema.parse(cost)).toEqual(cost);
    expect(CostDataSchema.safeParse({ ...cost, inputTokens: -1 }).success).toBe(false);
  });
});

describe('CheckpointSchema', () => {
  const checkpoint = {
    runId: 'run-1',
    caseId: 'case-17',
    nextStep: 'judge',
    attempt: 1,
    completedSteps: ['intake', 'investigate', 'argue'],
    state: { tirionSessionId: null },
    savedAt: '2026-12-21T23:41:00Z',
  };

  it('accepts a valid checkpoint', () => {
    expect(CheckpointSchema.parse(checkpoint)).toEqual(checkpoint);
  });

  it('rejects unknown steps and a missing state', () => {
    expect(CheckpointSchema.safeParse({ ...checkpoint, nextStep: 'appeal' }).success).toBe(false);
    const { state: _s, ...noState } = checkpoint;
    expect(CheckpointSchema.safeParse(noState).success).toBe(false);
  });

  it('requires a positive attempt', () => {
    expect(CheckpointSchema.safeParse({ ...checkpoint, attempt: 0 }).success).toBe(false);
    const { attempt: _a, ...noAttempt } = checkpoint;
    expect(CheckpointSchema.safeParse(noAttempt).success).toBe(false);
  });
});
