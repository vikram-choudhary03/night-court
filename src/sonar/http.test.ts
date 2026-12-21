import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SonarHttp, parseRetryAfter, type SonarEvent, type SonarHttpConfig } from './http.js';
import { SonarProjectStatusSchema } from './schemas.js';

const OK_GATE = '{"projectStatus":{"status":"OK","conditions":[]}}';

let dir: string;
let events: SonarEvent[];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sonar-http-'));
  events = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function http(bodies: string[], config: Partial<SonarHttpConfig> = {}) {
  let requests = 0;
  const instance = new SonarHttp({
    baseUrl: 'https://sonar.test',
    token: undefined,
    fetch: () => {
      requests++;
      const body = bodies.shift() ?? '';
      return Promise.resolve(
        new Response(body, { headers: { 'content-type': 'application/json' } }),
      );
    },
    now: () => 0,
    sleep: () => Promise.resolve(),
    cacheDir: join(dir, 'run'),
    minIntervalMs: 0,
    maxRetries: 0,
    backoffMs: 0,
    onEvent: (event) => events.push(event),
    ...config,
  });
  return { instance, requests: () => requests };
}

const getGate = (instance: SonarHttp) =>
  instance.get('api/qualitygates/project_status', { projectKey: 'p' }, SonarProjectStatusSchema);

describe('SonarHttp', () => {
  it('rejects a body that is not JSON', async () => {
    await expect(getGate(http(['not json']).instance)).rejects.toThrow(
      'GET api/qualitygates/project_status: invalid JSON',
    );
  });

  it('rejects JSON of an unexpected shape and does not cache it', async () => {
    const { instance } = http(['{"projectStatus":{"status":"MAYBE"}}']);
    await expect(getGate(instance)).rejects.toThrow(
      'unexpected response shape at projectStatus.status',
    );
    await expect(readdir(join(dir, 'run'))).rejects.toThrow();
  });

  it('writes the cache atomically and ignores a corrupt entry', async () => {
    const first = http([OK_GATE]);
    await getGate(first.instance);
    const files = await readdir(join(dir, 'run'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.json$/);

    await writeFile(join(dir, 'run', files[0] ?? ''), '{"nobody":1}');
    const second = http([OK_GATE]);
    await getGate(second.instance);
    expect(second.requests()).toBe(1);

    await writeFile(join(dir, 'run', files[0] ?? ''), '{broken');
    const third = http([OK_GATE]);
    await getGate(third.instance);
    expect(third.requests()).toBe(1);
  });

  it('still answers when the cache cannot be written', async () => {
    const blocker = join(dir, 'file');
    await writeFile(blocker, '');
    const { instance } = http([OK_GATE], { cacheDir: join(blocker, 'run') });
    expect(await getGate(instance)).toEqual({ projectStatus: { status: 'OK' } });
    expect(events.some((e) => e.type === 'cache_write_failed')).toBe(true);
  });

  it('keeps a 4xx error without a Sonar error body generic', async () => {
    const { instance } = http([], {
      fetch: () => Promise.resolve(new Response('{"oops":true}', { status: 400 })),
    });
    await expect(getGate(instance)).rejects.toThrow(/HTTP 400$/);
  });

  it('reports a non-Error network failure', async () => {
    const { instance } = http([], { fetch: () => Promise.reject(new Error('reset')) });
    await expect(getGate(instance)).rejects.toThrow('network error: reset');
    const odd = http([], { fetch: () => Promise.reject('socket hang up' as unknown as Error) });
    await expect(getGate(odd.instance)).rejects.toThrow('network error: socket hang up');
  });
});

describe('parseRetryAfter', () => {
  it.each([
    ['5', 5000],
    [' 0 ', 0],
    ['Wed, 21 Oct 2026 07:28:00 GMT', undefined],
    [null, undefined],
  ] as const)('parses %s', (value, expected) => {
    expect(parseRetryAfter(value)).toBe(expected);
  });
});
