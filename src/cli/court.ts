import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openRunPorts, runNight, type NightOptions, type NightResult } from '../court/index.js';
import { resolveRunsRoot } from '../log/index.js';

export const COURT_USAGE = `Usage: npm run court -- [--new] [--mock-models] [--limit <n>] [--concurrency <n>]
                        [--min-hours <n>] [--case <sonarIssueKey>]...

  (no flags)        resume the latest run, or start the first one
  --new             start a fresh run
  --mock-models     offline dry run: mock docket, models, fixer and GitHub
  --limit <n>       put at most n cases on a new docket
  --concurrency <n> hear n cases at once (default 1)
  --min-hours <n>   keep watch until n hours after the run started: every 10 minutes, hear new or
                    reopened issues and re-check merged fixes
  --case <key>      with --new: hear only this SonarQube issue (repeatable)

A real run needs MODEL_PROVIDER, its API key, SONAR_TOKEN, SONAR_ORG, SONAR_TARGET_PROJECT,
TARGET_REPO_DIR (a clean checkout) and TARGET_GH_REPO (owner/name). It opens and merges real PRs.`;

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

function hours(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error('--min-hours must be a positive number');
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
      'min-hours': { type: 'string' },
      case: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.case !== undefined && !values.new) {
    throw new Error('--case chooses the docket of a new run; use it with --new');
  }
  return {
    cases: values.case,
    minHours: hours(values['min-hours']),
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
      cases: options.cases,
      minHours: options.minHours,
      open: openRunPorts({ mockRoot: deps.mockRoot, env }),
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
