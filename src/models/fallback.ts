/**
 * What to do when a model refuses a call: wait and ask again, try the next model of the chain, or set a
 * model aside until its quota returns. This is the only retry policy of a court agent: Omega's own is
 * turned off, so the two cannot multiply each other.
 */

/** A vendor wait up to this long is waited out; a longer one means the quota is spent. */
export const SHORT_DELAY_MS = 120_000;
export const MAX_RETRIES = 3;
const BACKOFF_MS = 2_000;

export interface ModelFailure {
  /** `limited` moves along the chain; `transient` is only retried on the same model. */
  readonly kind: 'limited' | 'transient';
  /** Short, for the log: never the vendor's response body. */
  readonly reason: string;
  readonly retryAfterMs?: number | undefined;
}

const UNIT_MS: Readonly<Record<string, number>> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };

/** `7166s`, `1h59m26.9s` or `350ms`, in milliseconds. */
function durationMs(text: string): number | undefined {
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d{1,9}(?:\.\d{1,12})?)(ms|h|m|s)/g)) {
    total += Number(amount) * (UNIT_MS[unit ?? ''] ?? 0);
  }
  return total > 0 ? Math.round(total) : undefined;
}

/** Gemini names the wait in the response body (RetryInfo), which Omega leaves unread. */
export function retryDelayFromBody(message: string): number | undefined {
  const found =
    /"retryDelay":\s{0,5}"([\d.hms]{1,40})"/.exec(message) ??
    /retry in ([\d.hms]{1,40})/i.exec(message);
  return found?.[1] === undefined ? undefined : durationMs(found[1]);
}

const TRANSIENT_STATUS: ReadonlySet<number> = new Set([408, 500, 502, 504, 529]);
const TRANSIENT_ERRORS: ReadonlySet<string> = new Set([
  'ModelStreamInterruptedError',
  'ModelStreamStalledError',
]);
const NETWORK_FAILURE =
  /fetch failed|other side closed|socket hang ?up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/i;

/** `undefined` for an error that asking again cannot mend. */
export function classifyModelError(error: unknown): ModelFailure | undefined {
  if (!(error instanceof Error)) return undefined;
  const { status, retryAfterMs } = error as { status?: unknown; retryAfterMs?: unknown };
  if (status === 429 || status === 503) {
    const asked =
      typeof retryAfterMs === 'number' ? retryAfterMs : retryDelayFromBody(error.message);
    return { kind: 'limited', reason: `HTTP ${status}`, retryAfterMs: asked };
  }
  if (typeof status === 'number') {
    return TRANSIENT_STATUS.has(status)
      ? { kind: 'transient', reason: `HTTP ${status}` }
      : undefined;
  }
  if (TRANSIENT_ERRORS.has(error.name) || NETWORK_FAILURE.test(error.message)) {
    return { kind: 'transient', reason: error.name };
  }
  return undefined;
}

/** The models whose quota is spent, for one run. */
export class ModelAvailability {
  private readonly until = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  exhaust(model: string, until: number): void {
    this.until.set(model, Math.max(until, this.until.get(model) ?? 0));
  }

  /** When the model may be asked again; `undefined` if it may be asked now. */
  exhaustedUntil(model: string): number | undefined {
    const until = this.until.get(model);
    return until !== undefined && until > this.now() ? until : undefined;
  }
}

/** No model of the chain could answer. */
export class ModelsExhaustedError extends Error {
  constructor(
    /** Clock time (ms) from which at least one model is worth asking again. */
    readonly retryAt: number,
    detail: string,
  ) {
    super(`every model in the chain is exhausted: ${detail}`);
    this.name = 'ModelsExhaustedError';
  }
}

export interface Fallback {
  readonly from: string;
  /** `null` when no model of the chain is left. */
  readonly to: string | null;
  readonly reason: string;
  /** Set when `from` is out of quota until then. */
  readonly until?: number | undefined;
}

export interface FallbackOptions<T> {
  /** Model ids, best first. */
  readonly chain: readonly string[];
  readonly attempt: (model: string) => Promise<T>;
  readonly availability: ModelAvailability;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly onFallback: (fallback: Fallback) => unknown;
}

interface GaveUp {
  readonly reason: string;
  readonly retryAt: number;
  readonly until?: number;
}

/** Asks one model, waiting out short refusals. Throws what cannot be mended by another model. */
async function askModel<T>(
  model: string,
  options: FallbackOptions<T>,
): Promise<{ value: T } | GaveUp> {
  const now = options.now ?? Date.now;
  for (let retries = 0; ; retries += 1) {
    try {
      return { value: await options.attempt(model) };
    } catch (error) {
      const failure = classifyModelError(error);
      if (failure === undefined) throw error;
      const { kind, reason, retryAfterMs } = failure;
      if (retryAfterMs !== undefined && retryAfterMs > SHORT_DELAY_MS) {
        const until = now() + retryAfterMs;
        options.availability.exhaust(model, until);
        const wait = Math.round(retryAfterMs / 1000);
        return { reason: `${reason}, quota spent for ${wait}s`, retryAt: until, until };
      }
      if (retries < MAX_RETRIES) {
        await options.sleep(retryAfterMs ?? BACKOFF_MS * 2 ** retries);
        continue;
      }
      if (kind === 'transient') throw error;
      return {
        reason: `${reason} after ${MAX_RETRIES} retries`,
        retryAt: now() + (retryAfterMs ?? 0),
      };
    }
  }
}

/** Runs `attempt` on the first model of the chain that answers. */
export async function withFallback<T>(options: FallbackOptions<T>): Promise<T> {
  const { chain, availability } = options;
  const retryTimes: number[] = [];
  let detail = 'all are waiting for their quota';
  for (const [index, model] of chain.entries()) {
    const spent = availability.exhaustedUntil(model);
    if (spent !== undefined) {
      retryTimes.push(spent);
      continue;
    }
    const result = await askModel(model, options);
    if ('value' in result) return result.value;
    const next = chain.slice(index + 1).find((m) => !availability.exhaustedUntil(m));
    await options.onFallback({
      from: model,
      to: next ?? null,
      reason: result.reason,
      until: result.until,
    });
    retryTimes.push(result.retryAt);
    detail = `${model}: ${result.reason}`;
  }
  throw new ModelsExhaustedError(Math.min(...retryTimes), detail);
}
