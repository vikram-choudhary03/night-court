import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { SonarErrorBodySchema } from './schemas.js';

/** The subset of the global `fetch` the client uses; inject a fake one in tests. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Things the Sonar client reports. Never contains the token. */
export type SonarEvent =
  | { type: 'request'; method: HttpMethod; path: string; attempt: number }
  | {
      type: 'retry';
      method: HttpMethod;
      path: string;
      attempt: number;
      reason: string;
      delayMs: number;
    }
  | { type: 'cache_hit'; path: string }
  | { type: 'cache_write_failed'; path: string; reason: string }
  | { type: 'issue_skipped'; issueKey: string; reason: string }
  | { type: 'results_truncated'; total: number; fetched: number };

export type HttpMethod = 'GET' | 'POST';

export interface SonarHttpConfig {
  baseUrl: string;
  token: string | undefined;
  fetch: FetchLike;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Directory for this run's GET cache; `undefined` disables caching. */
  cacheDir: string | undefined;
  minIntervalMs: number;
  maxRetries: number;
  backoffMs: number;
  onEvent: (event: SonarEvent) => void;
}

/** A Sonar Web API call that failed for good (after any retries). */
export class SonarApiError extends Error {
  override readonly name = 'SonarApiError';
  constructor(
    message: string,
    readonly path: string,
    readonly status: number | undefined,
    readonly sonarMessages: readonly string[] = [],
  ) {
    super(message);
  }
}

type Outcome =
  | { kind: 'ok'; body: unknown }
  | { kind: 'retry'; reason: string; status: number | undefined; retryAfterMs: number | undefined }
  | { kind: 'fail'; error: SonarApiError };

/**
 * HTTP layer for the SonarQube Cloud Web API: one request every `minIntervalMs`, retries with
 * exponential backoff on 429 / 5xx / HTML / network errors, and a per-run on-disk cache for GETs.
 *
 * POSTs are only retried on 429 (the server refused the request, so nothing was written); a 5xx
 * after a POST may or may not have taken effect, so the caller decides whether to re-run.
 */
export class SonarHttp {
  readonly #config: SonarHttpConfig;
  #lastRequestAt: number | undefined;

  constructor(config: SonarHttpConfig) {
    this.#config = config;
  }

  get hasToken(): boolean {
    return this.#config.token !== undefined;
  }

  async get<T>(
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T>,
    options: { cache?: boolean } = {},
  ): Promise<T> {
    const query = new URLSearchParams(params).toString();
    const url = `${this.#config.baseUrl}/${path}?${query}`;
    const useCache = options.cache !== false && this.#config.cacheDir !== undefined;
    if (useCache) {
      const cached = await this.#readCache(url, schema);
      if (cached !== undefined) {
        this.#config.onEvent({ type: 'cache_hit', path });
        return cached;
      }
    }
    const body = await this.#send('GET', path, url, undefined, schema);
    if (useCache) await this.#writeCache(path, url, body);
    return body;
  }

  async post<T>(path: string, params: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    const form = new URLSearchParams(params).toString();
    return this.#send('POST', path, `${this.#config.baseUrl}/${path}`, form, schema);
  }

  async #send<T>(
    method: HttpMethod,
    path: string,
    url: string,
    form: string | undefined,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const { maxRetries, backoffMs, onEvent } = this.#config;
    for (let attempt = 1; ; attempt++) {
      await this.#throttle();
      onEvent({ type: 'request', method, path, attempt });
      const outcome = await this.#attempt(method, path, url, form);
      if (outcome.kind === 'ok') return this.#validate(path, outcome.body, schema);
      if (outcome.kind === 'fail') throw outcome.error;

      const retryable = method === 'GET' || outcome.status === 429;
      if (!retryable || attempt > maxRetries) {
        throw new SonarApiError(
          `${method} ${path} failed after ${attempt} attempt(s): ${outcome.reason}`,
          path,
          outcome.status,
        );
      }
      const delayMs = Math.max(outcome.retryAfterMs ?? 0, backoffMs * 2 ** (attempt - 1));
      onEvent({ type: 'retry', method, path, attempt, reason: outcome.reason, delayMs });
      await this.#config.sleep(delayMs);
    }
  }

  async #attempt(
    method: HttpMethod,
    path: string,
    url: string,
    form: string | undefined,
  ): Promise<Outcome> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.#config.token !== undefined) headers.Authorization = `Bearer ${this.#config.token}`;
    if (form !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded';

    let response: Response;
    let text: string;
    try {
      response = await this.#config.fetch(url, { method, headers, body: form });
      text = await response.text();
    } catch (error) {
      const reason = `network error: ${error instanceof Error ? error.message : String(error)}`;
      return { kind: 'retry', reason, status: undefined, retryAfterMs: undefined };
    }

    const { status } = response;
    if (status === 429 || status >= 500) {
      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      return { kind: 'retry', reason: `HTTP ${status}`, status, retryAfterMs };
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/html') || text.trimStart().startsWith('<')) {
      return {
        kind: 'retry',
        reason: `HTML response (HTTP ${status})`,
        status,
        retryAfterMs: undefined,
      };
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return {
        kind: 'fail',
        error: new SonarApiError(`${method} ${path}: invalid JSON`, path, status),
      };
    }
    if (!response.ok) {
      const parsed = SonarErrorBodySchema.safeParse(body);
      const messages = parsed.success ? parsed.data.errors.map((e) => e.msg) : [];
      const detail = messages.length > 0 ? `: ${messages.join('; ')}` : '';
      const error = new SonarApiError(
        `${method} ${path}: HTTP ${status}${detail}`,
        path,
        status,
        messages,
      );
      return { kind: 'fail', error };
    }
    return { kind: 'ok', body };
  }

  #validate<T>(path: string, body: unknown, schema: z.ZodType<T>): T {
    const parsed = schema.safeParse(body);
    if (parsed.success) return parsed.data;
    const where = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
    throw new SonarApiError(`${path}: unexpected response shape at ${where}`, path, undefined);
  }

  async #throttle(): Promise<void> {
    const { now, sleep, minIntervalMs } = this.#config;
    if (this.#lastRequestAt !== undefined) {
      const wait = this.#lastRequestAt + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
    }
    this.#lastRequestAt = now();
  }

  #cacheFile(url: string): string {
    const key = createHash('sha256').update(url).digest('hex');
    return join(this.#config.cacheDir ?? '', `${key}.json`);
  }

  async #readCache<T>(url: string, schema: z.ZodType<T>): Promise<T | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.#cacheFile(url), 'utf8');
    } catch {
      return undefined;
    }
    try {
      const entry: unknown = JSON.parse(raw);
      if (typeof entry !== 'object' || entry === null || !('body' in entry)) return undefined;
      const parsed = schema.safeParse(entry.body);
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  async #writeCache(path: string, url: string, body: unknown): Promise<void> {
    const file = this.#cacheFile(url);
    try {
      await mkdir(this.#config.cacheDir ?? '', { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ url, body })}\n`, 'utf8');
      await rename(tmp, file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.#config.onEvent({ type: 'cache_write_failed', path, reason });
    }
  }
}

/** Parse a `Retry-After` header given in seconds; HTTP dates are ignored. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim()) * 1000;
}
