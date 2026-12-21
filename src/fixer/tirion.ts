import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Exit classes for a headless Tirion run (`tirion --help`, "Exit codes"). */
export type ExitClass =
  'done' | 'incomplete' | 'usage-error' | 'not-found' | 'retry-safe' | 'killed' | 'unknown';

export function classifyExit(code: number | null, signal: NodeJS.Signals | null = null): ExitClass {
  if (code === null) return signal ? 'killed' : 'unknown';
  switch (code) {
    case 0:
      return 'done';
    case 1:
      return 'incomplete';
    case 2:
      return 'usage-error';
    case 3:
      return 'not-found';
    case 75:
      return 'retry-safe';
    case 130:
    case 143:
      return 'killed';
    default:
      return 'unknown';
  }
}

const TokenTotalsSchema = z
  .object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    estimated_usd_micros: z.number().optional(),
  })
  .loose();

/** The parts of Tirion's `result-json` (schema_version 1) the Fixer relies on. A cancelled run omits several. */
export const TirionResultSchema = z
  .object({
    schema_version: z.number(),
    session_id: z.string().min(1),
    outcome: z.object({ status: z.string().min(1) }).loose(),
    exit_code: z.number().nullish(),
    exit_classification: z.string().nullish(),
    stop_reason: z.string().nullish(),
    configured_model: z.string().nullish(),
    effective_model: z.string().nullish(),
    usage: z
      .object({ session: TokenTotalsSchema.optional(), turn: TokenTotalsSchema.optional() })
      .loose()
      .optional(),
  })
  .loose();
export type TirionResult = z.infer<typeof TirionResultSchema>;

/** Parses a result file; undefined when it is not JSON or does not match the schema. */
export function parseResult(raw: string): TirionResult | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = TirionResultSchema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

/** Deterministic per case+attempt, so a crash before any output still leaves a resumable handle. */
export function sessionIdFor(caseId: string, attempt: number): string {
  const digest = createHash('sha256').update(`night-court:${caseId}:${attempt}`).digest('hex');
  return `sess_${digest.slice(0, 16)}`;
}

export interface TirionArgsOptions {
  repoDir: string;
  resultFile: string;
  sessionId: string;
  /** Resume an existing session (`--resume`) instead of choosing the id for a new one. */
  resume: boolean;
  model: string;
  maxModelRequests: number;
  timeoutSeconds: number;
  allowNetwork?: string;
}

export function buildTirionArgs(o: TirionArgsOptions): string[] {
  return [
    ...(o.resume ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
    '--prompt',
    '-',
    '--cd',
    o.repoDir,
    '--mode',
    'build',
    '--build-base-model',
    o.model,
    '--format',
    'result-json',
    '--result-file',
    o.resultFile,
    '--max-model-requests',
    String(o.maxModelRequests),
    '--timeout',
    String(o.timeoutSeconds),
    '--prompt-permission-mode',
    'allow-and-record',
    `--allow-network=${o.allowNetwork ?? 'github.com'}`,
  ];
}
