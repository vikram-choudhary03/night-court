import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  createMockRunPorts,
  createRealRunPorts,
  runNight,
  type NightOptions,
  type NightResult,
} from '../court/index.js';
import { resolveRunsRoot } from '../log/index.js';

export const COURT_USAGE = `Usage: npm run court -- [--new] [--mock-models] [--limit <n>] [--concurrency <n>]

  (no flags)        resume the latest run, or start the first one
  --new             start a fresh run
  --mock-models     offline dry run: mock docket, models, fixer and GitHub
  --limit <n>       put at most n cases on a new docket
  --concurrency <n> hear n cases at once (default 1)

A real run needs MODEL_PROVIDER, its API key, SONAR_TOKEN, SONAR_ORG, SONAR_TARGET_PROJECT,
TARGET_REPO_DIR (a clean checkout) and TARGET_GH_REPO (owner/name). It opens and merges real PRs.`;

/** Root of everything a mock run writes besides its event log. */
const MOCK_ROOT = join('.omega', 'mock');

/** Knobs of `--mock-models` runs, for the pull-the-plug test. */
const MockEnvSchema = z.object({
  NIGHT_COURT_MOCK_DIR: z.string().min(1).optional(),
  NIGHT_COURT_MOCK_DELAY_MS: z.coerce.number().int().nonnegative().max(60_000).optional(),
});

export interface CourtCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly runsRoot?: string;
  readonly mockRoot?: string;
  readonly run?: (options: NightOptions) => Promise<NightResult>;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
}

function positive(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

function parseCourtArgs(args: readonly string[]) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      new: { type: 'boolean', default: false },
      'mock-models': { type: 'boolean', default: false },
      limit: { type: 'string' },
      concurrency: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  return {
    fresh: values.new,
    mock: values['mock-models'],
    limit: positive(values.limit, 'limit'),
    concurrency: positive(values.concurrency, 'concurrency'),
    help: values.help,
  };
}

function describe(result: NightResult): string {
  if (result.status === 'already_finished') {
    return `night-court: run ${result.runId} already finished; use --new to start another.`;
  }
  const heard = `${result.done} of ${result.totalCases} case(s) heard, ${result.failed} failed`;
  return `night-court: run ${result.runId} finished: ${heard}.`;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `npm run court`. Returns the process exit code. */
export async function courtMain(args: readonly string[], deps: CourtCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text));
  const err = deps.err ?? ((text: string) => console.error(text));
  let options: ReturnType<typeof parseCourtArgs>;
  try {
    options = parseCourtArgs(args);
  } catch (error) {
    err(`${message(error)}\n\n${COURT_USAGE}`);
    return 2;
  }
  if (options.help) {
    out(COURT_USAGE);
    return 0;
  }
  const env = deps.env ?? process.env;
  try {
    const result = await (deps.run ?? runNight)({
      runsRoot: deps.runsRoot ?? resolveRunsRoot(env),
      fresh: options.fresh,
      mock: options.mock,
      limit: options.limit,
      concurrency: options.concurrency,
      open: async (manifest) => {
        if (!manifest.mock) return createRealRunPorts({ runId: manifest.runId, env });
        const mockEnv = MockEnvSchema.parse(env);
        const mockRoot = deps.mockRoot ?? mockEnv.NIGHT_COURT_MOCK_DIR ?? MOCK_ROOT;
        return createMockRunPorts(join(mockRoot, manifest.runId), {
          delayMs: mockEnv.NIGHT_COURT_MOCK_DELAY_MS ?? 0,
        });
      },
    });
    out(describe(result));
    return result.status === 'finished' && result.failed > 0 ? 1 : 0;
  } catch (error) {
    err(`night-court: ${message(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await courtMain(process.argv.slice(2));
}
