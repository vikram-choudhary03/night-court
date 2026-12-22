import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readLatestRun } from '../court/index.js';
import { findRunDir, readEvents, resolveRunsRoot } from '../log/index.js';
import { claimNight, runScheduler, tick, type SchedulerDeps } from '../schedule/index.js';
import { courtMain } from './court.js';

export const NIGHT_USAGE = `Usage: npm run night -- [--once] [--mock-models] [--limit <n>] [--concurrency <n>]

  (no flags)        stay running and start the court at 22:00 Asia/Kolkata, once per night
  --once            look once: start the court if tonight is due and not yet taken, then exit
  --mock-models     dry run with the mock court and its own run store
  --limit <n>       passed to the court
  --concurrency <n> passed to the court

A night is due from 22:00 to 04:00 IST. A real night opens and merges real PRs.`;

export interface NightCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  /** Directory that holds `.omega/`; default the working directory. */
  readonly rootDir?: string;
  readonly runsRoot?: string;
  readonly court?: (args: readonly string[]) => Promise<number>;
  readonly claim?: SchedulerDeps['claim'];
  readonly now?: () => Date;
  readonly sleep?: SchedulerDeps['sleep'];
  readonly signal?: AbortSignal;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
}

function parseNightArgs(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    options: {
      once: { type: 'boolean', default: false },
      'mock-models': { type: 'boolean', default: false },
      limit: { type: 'string' },
      concurrency: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  }).values;
}

type NightArgs = ReturnType<typeof parseNightArgs>;

function flag(name: string, value: string | undefined): string[] {
  if (value === undefined) return [];
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`--${name} must be a positive integer`);
  return [`--${name}`, value];
}

/**
 * Starts tonight's court. A run that an earlier night left unfinished is finished first: a new run
 * would hear its cases again and could repeat their fixes.
 */
function launcher(options: NightArgs, deps: NightCliDeps): () => Promise<number> {
  const env = deps.env ?? process.env;
  const runsRoot = deps.runsRoot ?? resolveRunsRoot(env);
  const court = deps.court ?? ((args: readonly string[]) => courtMain(args, { env, runsRoot }));
  const mock = options['mock-models'];
  const shared = [...(mock ? ['--mock-models'] : []), ...flag('concurrency', options.concurrency)];
  const fresh = ['--new', ...shared, ...flag('limit', options.limit)];
  const unfinished = async (): Promise<boolean> => {
    const latest = await readLatestRun(runsRoot);
    if (latest === undefined || latest.mock !== mock) return false;
    const dir = await findRunDir(runsRoot, latest.runId);
    const events = dir === undefined ? [] : await readEvents(dir);
    return !events.some((e) => e.type === 'run.finished');
  };
  return async () => {
    let resumed = 0;
    if (await unfinished()) {
      resumed = await court(shared);
      // Still unfinished: a new run would hear its cases again.
      if (await unfinished()) return resumed || 1;
    }
    const started = await court(fresh);
    return started || resumed;
  };
}

function schedulerDeps(options: NightArgs, deps: NightCliDeps): SchedulerDeps {
  // A dry run must not use up the real night, so it has its own store.
  const omegaDir = join(deps.rootDir ?? '.', '.omega', ...(options['mock-models'] ? ['mock'] : []));
  const paths = { runStore: join(omegaDir, 'runs.sqlite'), workDir: join(omegaDir, 'night') };
  return {
    claim: deps.claim ?? ((slot, now) => claimNight(slot, now, paths)),
    launch: launcher(options, deps),
    log: deps.out ?? ((text: string) => console.log(`night-court: ${text}`)),
    now: deps.now,
    sleep: deps.sleep,
  };
}

/** Aborts on the first Ctrl-C or SIGTERM; a second one kills the process as usual. */
function stopSignal(): AbortSignal {
  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const) {
    process.once(name, () => controller.abort());
  }
  return controller.signal;
}

/** `npm run night`. Returns the process exit code. */
export async function nightMain(args: readonly string[], deps: NightCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text));
  const err = deps.err ?? ((text: string) => console.error(text));
  let options: NightArgs;
  let scheduler: SchedulerDeps;
  try {
    options = parseNightArgs(args);
    scheduler = schedulerDeps(options, deps);
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n\n${NIGHT_USAGE}`);
    return 2;
  }
  if (options.help) {
    out(NIGHT_USAGE);
    return 0;
  }
  try {
    if (options.once) {
      const outcome = await tick(scheduler);
      scheduler.log(`night check: ${outcome}`);
      return outcome === 'launch_failed' ? 1 : 0;
    }
    scheduler.log('waiting for 22:00 Asia/Kolkata; Ctrl-C to stop');
    await runScheduler(scheduler, deps.signal ?? stopSignal());
    return 0;
  } catch (error) {
    err(`night-court: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await nightMain(process.argv.slice(2));
}
