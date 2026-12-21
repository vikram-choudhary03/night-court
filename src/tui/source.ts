import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseCourtEventLine, type CourtEvent } from '../contracts/index.js';
import { pidFileAlive } from './liveness.js';

/** Where the live view gets its events and how it knows the court process is still there. */
export interface CourtEventSource {
  /** Shown in the CLI, e.g. the fixture path or run directory. */
  readonly label: string;
  /** Events in order; ends when the source has no more, or when `signal` aborts. */
  events(signal: AbortSignal): AsyncIterable<CourtEvent>;
  /** False once the process writing the events is gone. */
  isCourtAlive(): Promise<boolean>;
}

/** The committed fixture run used by `npm run watch -- --fixture` and the tests. */
export const FIXTURE_EVENTS_PATH = fileURLToPath(
  new URL('./fixtures/events.jsonl', import.meta.url),
);

/** Read a JSONL file of court events, skipping blank and invalid lines. */
export async function* readEventsFile(
  path: string,
  signal?: AbortSignal,
): AsyncGenerator<CourtEvent> {
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }) });
  try {
    for await (const line of lines) {
      if (signal?.aborted) return;
      const event = parseCourtEventLine(line);
      if (event) yield event;
    }
  } finally {
    lines.close();
  }
}

export interface FixtureSourceOptions {
  /** Pause before each event so a replay looks live; 0 replays at once. */
  readonly delayMs?: number;
}

/** Replay a recorded events.jsonl. No court process stands behind a fixture, so it is never alive. */
export function fixtureSource(
  path: string = FIXTURE_EVENTS_PATH,
  options: FixtureSourceOptions = {},
): CourtEventSource {
  const delayMs = options.delayMs ?? 0;
  return {
    label: `fixture ${path}`,
    async *events(signal) {
      for await (const event of readEventsFile(path, signal)) {
        if (delayMs > 0) {
          try {
            await sleep(delayMs, undefined, { signal });
          } catch {
            return;
          }
        }
        yield event;
      }
    },
    isCourtAlive: () => Promise.resolve(false),
  };
}

/** Signature of P6's `tail()` in src/log/. */
export type TailFn = (
  runDir: string,
  options?: { signal?: AbortSignal; pollMs?: number; fromStart?: boolean },
) => AsyncIterable<CourtEvent>;

/** What the live view needs from src/log/ (P6). */
export interface LiveWiring {
  readonly tail: TailFn;
  /** The newest run directory under `runs/`, or undefined when there is none. */
  readonly latestRunDir: () => Promise<string | undefined>;
}

/** Name of the file the court writes its process id to inside a run directory. */
export const COURT_PID_FILE = 'court.pid';

/** Follow a live run directory with P6's tail; the court is alive while its pid file names a live process. */
export function liveSource(
  runDir: string,
  tail: TailFn,
  isCourtAlive: () => Promise<boolean> = () => pidFileAlive(join(runDir, COURT_PID_FILE)),
): CourtEventSource {
  return {
    label: `run ${runDir}`,
    events: (signal) => tail(runDir, { signal, fromStart: true }),
    isCourtAlive,
  };
}
