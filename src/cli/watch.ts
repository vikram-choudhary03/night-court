import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findLatestRunDir, readEvents, tail } from '../log/index.js';
import {
  renderScreen,
  SCREEN_COLUMNS,
  SCREEN_ROWS,
  startTerminalView,
  type ViewHost,
} from '../tui/app.js';
import type { ViewContext } from '../tui/spec.js';
import { createWatch, replayAll } from '../tui/controller.js';
import {
  FIXTURE_EVENTS_PATH,
  fixtureSource,
  liveSource,
  type CourtEventSource,
  type LiveWiring,
} from '../tui/source.js';

/** Pause between fixture events in the interactive replay, so the demo looks live. */
const FIXTURE_DELAY_MS = 250;

export const WATCH_USAGE = `Usage: npm run watch -- [--fixture] [--events <file>] [--delay <ms>] [--print]
                       [--hours <n>] [--repo <owner/name>] [--size <cols>x<rows>]

  (no flags)      follow the latest run in runs/
  --fixture       replay the committed fixture run
  --events <file> replay this events.jsonl instead of the fixture
  --delay <ms>    pause between replayed events (default ${FIXTURE_DELAY_MS})
  --print         print the final screen as text and exit (also used without a TTY)
  --hours <n>     the run's target length (its --min-hours), shown as progress
  --repo <name>   the judged repository (default: TARGET_GH_REPO)
  --size <WxH>    screen size for --print (default 80x24)

Press q or Esc to quit.`;

export interface WatchCliDeps {
  /** Live tail and latest-run lookup; src/log/ by default. */
  readonly live?: LiveWiring;
  /** Where the interactive view runs; the terminal by default. */
  readonly startView?: (context: ViewContext) => ViewHost;
  readonly isTty?: boolean;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
}

/** The live view of the latest run. */
export const LIVE_WIRING: LiveWiring = { tail, latestRunDir: () => findLatestRunDir() };

/** A printed screen is one snapshot: it reads the log once instead of following it. */
const SNAPSHOT_WIRING: LiveWiring = {
  latestRunDir: LIVE_WIRING.latestRunDir,
  tail: async function* (runDir) {
    yield* await readEvents(runDir);
  },
};

interface WatchArgs {
  readonly fixture: boolean;
  readonly events: string | undefined;
  readonly delayMs: number;
  readonly print: boolean;
  readonly help: boolean;
  readonly context: ViewContext;
  readonly columns: number;
  readonly rows: number;
}

function parseHours(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const hours = Number(text);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('--hours must be a number > 0');
  return hours;
}

function parseSize(text: string | undefined): { columns: number; rows: number } {
  if (text === undefined) return { columns: SCREEN_COLUMNS, rows: SCREEN_ROWS };
  const match = /^(\d+)x(\d+)$/.exec(text);
  if (!match) throw new Error('--size must look like 120x35');
  return { columns: Number(match[1]), rows: Number(match[2]) };
}

function parseWatchArgs(args: readonly string[]): WatchArgs {
  const { values } = parseArgs({
    args: [...args],
    options: {
      fixture: { type: 'boolean', default: false },
      events: { type: 'string' },
      delay: { type: 'string' },
      print: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      hours: { type: 'string' },
      repo: { type: 'string' },
      size: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  const delayMs = values.delay === undefined ? FIXTURE_DELAY_MS : Number(values.delay);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error('--delay must be a number >= 0');
  const targetHours = parseHours(values.hours);
  const repo = values.repo ?? process.env.TARGET_GH_REPO;
  return {
    fixture: values.fixture,
    events: values.events,
    delayMs,
    print: values.print,
    help: values.help,
    context: {
      ...(repo ? { repo } : {}),
      ...(targetHours === undefined ? {} : { targetHours }),
    },
    ...parseSize(values.size),
  };
}

async function pickSource(
  options: WatchArgs,
  deps: WatchCliDeps,
  interactive: boolean,
): Promise<CourtEventSource | string> {
  if (options.fixture || options.events !== undefined) {
    const delayMs = interactive ? options.delayMs : 0;
    return fixtureSource(options.events ?? FIXTURE_EVENTS_PATH, { delayMs });
  }
  const live = deps.live ?? (interactive ? LIVE_WIRING : SNAPSHOT_WIRING);
  const runDir = await live.latestRunDir();
  return runDir ? liveSource(runDir, live.tail) : 'No run directory found under runs/.';
}

async function runInteractive(source: CourtEventSource, host: ViewHost): Promise<number> {
  const abort = new AbortController();
  const watch = createWatch({ source, render: (state) => host.show(state) });
  const running = watch.run(abort.signal);
  const code = await host.done();
  abort.abort();
  await running;
  return code;
}

/** `npm run watch`: a read-only live view of the court. Returns the process exit code. */
export async function watchMain(args: readonly string[], deps: WatchCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((text: string) => process.stdout.write(`${text}\n`));
  const err = deps.err ?? ((text: string) => process.stderr.write(`${text}\n`));
  let options: WatchArgs;
  try {
    options = parseWatchArgs(args);
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n\n${WATCH_USAGE}`);
    return 2;
  }
  if (options.help) {
    out(WATCH_USAGE);
    return 0;
  }
  const interactive = !options.print && (deps.isTty ?? Boolean(process.stdout.isTTY));
  const source = await pickSource(options, deps, interactive);
  if (typeof source === 'string') {
    err(source);
    return 1;
  }
  if (!interactive) {
    const state = await replayAll(source);
    out(renderScreen(state, options.columns, options.rows, options.context).join('\n'));
    return 0;
  }
  return runInteractive(source, (deps.startView ?? startTerminalView)(options.context));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await watchMain(process.argv.slice(2));
}
