import { describe, expect, it } from 'vitest';
import { loadModelConfig, modelChainFor } from './config.js';
import {
  classifyModelError,
  MAX_RETRIES,
  ModelAvailability,
  ModelsExhaustedError,
  retryDelayFromBody,
  withFallback,
  type Fallback,
} from './fallback.js';

const failure = (status: number, extra: Record<string, unknown> = {}, message = 'refused') =>
  Object.assign(new Error(message), { status, ...extra });

/** Runs a two-model chain where `answers` says what each model does next. */
function harness(answers: Record<string, (Error | string)[]>) {
  const calls: string[] = [];
  const waits: number[] = [];
  const switches: Fallback[] = [];
  const availability = new ModelAvailability(() => 1000);
  const run = () =>
    withFallback({
      chain: ['a', 'b'],
      availability,
      now: () => 1000,
      sleep: async (ms) => void waits.push(ms),
      onFallback: (fallback) => switches.push(fallback),
      attempt: async (model) => {
        calls.push(model);
        const queue = answers[model] ?? [];
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next instanceof Error) throw next;
        return next ?? '';
      },
    });
  return { run, calls, waits, switches, availability };
}

describe('classifyModelError', () => {
  it('reads the wait from the error or the response body', () => {
    expect(classifyModelError(failure(429, { retryAfterMs: 5000 }))?.retryAfterMs).toBe(5000);
    expect(retryDelayFromBody('{"retryDelay": "7166s"}')).toBe(7_166_000);
    expect(retryDelayFromBody('Please retry in 1h59m26.9s.')).toBe(7_166_900);
    expect(retryDelayFromBody('no delay here')).toBeUndefined();
  });

  it('sorts errors into limited, transient and unmendable', () => {
    expect(classifyModelError(failure(503))?.kind).toBe('limited');
    expect(classifyModelError(failure(502))?.kind).toBe('transient');
    expect(classifyModelError(new Error('fetch failed'))?.kind).toBe('transient');
    expect(classifyModelError(failure(401))).toBeUndefined();
    expect(classifyModelError(new Error('bad input'))).toBeUndefined();
    expect(classifyModelError('text')).toBeUndefined();
  });
});

describe('withFallback', () => {
  it('waits out a short refusal on the same model', async () => {
    const test = harness({ a: [failure(429, { retryAfterMs: 30_000 }), 'ok'] });
    await expect(test.run()).resolves.toBe('ok');
    expect(test.calls).toEqual(['a', 'a']);
    expect(test.waits).toEqual([30_000]);
    expect(test.switches).toEqual([]);
  });

  it('retries a 503 three times, then moves on', async () => {
    const test = harness({ a: [failure(503)], b: ['ok'] });
    await expect(test.run()).resolves.toBe('ok');
    expect(test.calls).toEqual([...Array(MAX_RETRIES + 1).fill('a'), 'b']);
    expect(test.switches).toMatchObject([{ from: 'a', to: 'b' }]);
  });

  it('does not ask a model with a spent quota again', async () => {
    const test = harness({ a: [failure(429, { retryAfterMs: 7_166_000 })], b: ['ok'] });
    await test.run();
    await test.run();
    expect(test.calls).toEqual(['a', 'b', 'b']);
    expect(test.waits).toEqual([]);
    expect(test.availability.exhaustedUntil('a')).toBe(7_167_000);
  });

  it('gives up with the earliest time worth trying again', async () => {
    const test = harness({
      a: [failure(429, { retryAfterMs: 7_000_000 })],
      b: [failure(429, { retryAfterMs: 600_000 })],
    });
    await expect(test.run()).rejects.toMatchObject({ retryAt: 601_000 });
    await expect(test.run()).rejects.toThrow(ModelsExhaustedError);
    expect(test.calls).toEqual(['a', 'b']);
  });

  it('passes on errors another model cannot mend', async () => {
    const denied = harness({ a: [failure(401)] });
    await expect(denied.run()).rejects.toThrow('refused');
    expect(denied.calls).toEqual(['a']);
    const broken = harness({ a: [failure(500)] });
    await expect(broken.run()).rejects.toThrow('refused');
    expect(broken.calls).toEqual(Array(MAX_RETRIES + 1).fill('a'));
  });
});

describe('modelChainFor', () => {
  it('lets a role replace the shared list and drops repeats', () => {
    const config = loadModelConfig({
      ANTHROPIC_API_KEY: 'test-not-a-real-value',
      MODEL_STRONG: 's',
      MODEL_FALLBACK: ' x, s ,y,',
      MODEL_JUDGE_FALLBACK: 'z',
    });
    expect(modelChainFor('prosecutor', config)).toEqual(['s', 'x', 'y']);
    expect(modelChainFor('judge', config)).toEqual(['s', 'z']);
  });
});
