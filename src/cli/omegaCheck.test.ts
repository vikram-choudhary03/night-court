import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { OMEGA_CHECK_SPIKES, omegaCheckMain } from './omegaCheck.js';

/** A minimal OpenAI-compatible endpoint that answers every request with plain text. */
async function fakeEndpoint() {
  const models: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      models.push((JSON.parse(body) as { model: string }).model);
      const chunk = {
        id: 'c1',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'fake',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;
  return { server, models, url: `http://127.0.0.1:${port}/v1` };
}

describe('omega-check', () => {
  it('runs both spikes on an openai-compatible provider without an Anthropic key', async () => {
    const { server, models, url } = await fakeEndpoint();
    try {
      const code = await omegaCheckMain({
        env: {
          PATH: process.env['PATH'],
          MODEL_PROVIDER: 'openai-compatible',
          MODEL_BASE_URL: url,
          MODEL_API_KEY: 'test-key-not-real',
          MODEL_FAST: 'fake-small',
          MODEL_STRONG: 'fake-large',
        },
      });
      expect(code).toBe(0);
      expect(new Set(models)).toEqual(new Set(['fake-small', 'fake-large']));
    } finally {
      server.close();
    }
  }, 60_000);

  it.each([
    [{}, 'ANTHROPIC_API_KEY'],
    [{ MODEL_PROVIDER: 'mock' }, 'mock'],
    [{ MODEL_PROVIDER: 'openai-compatible' }, 'MODEL_BASE_URL'],
  ])('stops before running anything for %j', async (env, named) => {
    const errors: string[] = [];
    const ran: string[] = [];
    const code = await omegaCheckMain({
      env,
      err: (text) => errors.push(text),
      run: async (script) => ran.push(script),
    });
    expect(code).toBe(1);
    expect(errors[0]).toContain(named);
    expect(ran).toEqual([]);
  });

  it('stops at the first failing spike', async () => {
    const ran: string[] = [];
    const code = await omegaCheckMain({
      env: { ANTHROPIC_API_KEY: 'test-key-not-real' },
      run: async (script) => {
        ran.push(script);
        return 3;
      },
    });
    expect(code).toBe(3);
    expect(ran).toEqual([OMEGA_CHECK_SPIKES[0]]);
  });
});
