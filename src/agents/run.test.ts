/** The fallback chain through Omega's real chat-completions provider, against a local endpoint. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CourtEventInput } from '../log/index.js';
import {
  createModel,
  loadModelConfig,
  ModelAvailability,
  ModelsExhaustedError,
} from '../models/index.js';
import { callAgent } from './run.js';

let server: Server | undefined;
afterEach(() => void server?.close());

/** Answers by model name: a status refuses, anything else is a JSON reply. */
async function endpoint(refusals: Readonly<Record<string, number>>) {
  const asked: string[] = [];
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const { model } = z.object({ model: z.string() }).parse(JSON.parse(body));
      asked.push(model);
      const status = refusals[model] ?? 200;
      // Agents stream their calls, so a reply is server-sent events and a refusal is plain JSON.
      const ok = status === 200;
      response.writeHead(status, { 'content-type': ok ? 'text/event-stream' : 'application/json' });
      const delta = { role: 'assistant', content: '{"ok":true}' };
      const chunk = JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'stop' }] });
      const refusal = { error: { code: status, details: [{ retryDelay: '7166s' }] } };
      response.end(ok ? `data: ${chunk}\n\ndata: [DONE]\n\n` : JSON.stringify(refusal));
    });
  });
  await new Promise<void>((ready) => server?.listen(0, '127.0.0.1', ready));
  const config = loadModelConfig({
    MODEL_PROVIDER: 'openai-compatible',
    MODEL_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    MODEL_API_KEY: 'test-not-a-real-value',
    MODEL_FAST: 'first',
    MODEL_STRONG: 'first',
    MODEL_FALLBACK: 'second',
  });
  const events: CourtEventInput[] = [];
  const availability = new ModelAvailability();
  const call = () =>
    callAgent({
      role: 'judge',
      instructions: 'Answer in JSON.',
      prompt: 'ok?',
      schema: z.object({ ok: z.boolean() }),
      step: 'judge',
      caseId: 'c1',
      createModel: (role, modelName) => createModel(role, config, { modelName }),
      log: (event) => void events.push(event),
      availability,
      sleep: async () => undefined,
    });
  return { asked, events, call };
}

describe('callAgent fallback', () => {
  it('switches on a spent quota, logs it and skips that model afterwards', async () => {
    const { asked, events, call } = await endpoint({ first: 429 });
    await expect(call()).resolves.toMatchObject({ kind: 'ok' });
    await call();
    expect(asked).toEqual(['first', 'second', 'second']);
    const switches = events.filter((e) => e.type === 'model.fallback');
    expect(switches).toHaveLength(1);
    expect(switches[0]?.data).toMatchObject({
      role: 'judge',
      from: 'first',
      to: 'second',
      reason: 'HTTP 429, quota spent for 7166s',
    });
  });

  it('sends one request per attempt: Omega does not retry on top', async () => {
    const { asked, call } = await endpoint({ first: 503 });
    await call();
    // The 503 body names a long wait, so there is no retry at all.
    expect(asked).toEqual(['first', 'second']);
  });

  it('fails with ModelsExhaustedError when no model is left', async () => {
    const { call } = await endpoint({ first: 429, second: 429 });
    await expect(call()).rejects.toThrow(ModelsExhaustedError);
  });
});
