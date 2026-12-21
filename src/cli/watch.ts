import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { renderScreen, startTerminalView, type ViewHost } from '../tui/app.js';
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

  (no flags)      follow the latest run in runs/ (live tail arrives with P6)
  --fixture       replay the committed fixture run
  --events <file> replay this events.jsonl instead of the fixture
  --delay <ms>    pause between replayed events (default ${FIXTURE_DELAY_MS})
  --print         print the final 80x24 screen as text and exit (also used without a TTY)

Press q or Esc to quit.`;

export interface WatchCliDeps {
  /** Live tail and latest-run lookup from src/log/ (P6). Until P6 merges there is none. */
  readonly live?: LiveWiring;
  /** Where the interactive view runs; the terminal by default. */
  readonly startView?: () => ViewHost;
  readonly isTty?: boolean;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
}

/**
 * P6 follow-up: set this to `{ tail, latestRunDir }` imported from '../log/index.js' to turn on the
 * live view of the latest run.
 */
export const LIVE_WIRING: LiveWiring | undefined = undefined;

interface WatchArgs {
  readonly fixture: boolean;
  readonly events: string | undefined;
  readonly delayMs: number;
  readonly print: boolean;
  readonly help: boolean;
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
    },
    strict: true,
    allowPositionals: false,
  });
  const delayMs = values.delay === undefined ? FIXTURE_DELAY_MS : Number(values.delay);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error('--delay must be a number >= 0');
  return {
    fixture: values.fixture,
    events: values.events,
    delayMs,
    print: values.print,
    help: values.help,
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
  const live = deps.live ?? LIVE_WIRING;
  if (!live) {
    return 'Live tail of the latest run is not wired yet (it follows P6). Try: npm run watch -- --fixture';
  }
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
    out(renderScreen(await replayAll(source)).join('\n'));
    return 0;
  }
  return runInteractive(source, (deps.startView ?? startTerminalView)());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await watchMain(process.argv.slice(2));
}
