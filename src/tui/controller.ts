import type { CourtEventSource } from './source.js';
import {
  initialViewState,
  isAdjourned,
  markAdjourned,
  reduceCourtEvent,
  type ViewState,
} from './state.js';

/** No events for this long, with the court process gone, means the court adjourned. */
export const IDLE_ADJOURN_MS = 30_000;
/** How often the idle check runs. */
export const IDLE_CHECK_MS = 1_000;

/** Runs `fn` every `ms`; returns a function that stops it. Injectable so tests need no real timers. */
export type Schedule = (fn: () => void, ms: number) => () => void;

const defaultSchedule: Schedule = (fn, ms) => {
  const timer = setInterval(fn, ms);
  timer.unref();
  return () => clearInterval(timer);
};

export interface WatchOptions {
  readonly source: CourtEventSource;
  /** Called with every new state, including the initial one. */
  readonly render: (state: ViewState) => void;
  readonly idleMs?: number;
  readonly checkEveryMs?: number;
  readonly now?: () => number;
  readonly schedule?: Schedule;
}

export interface Watch {
  /** The latest view state. */
  state(): ViewState;
  /** Mark the court adjourned if it has been quiet for `idleMs` and its process is gone. */
  checkIdle(): Promise<void>;
  /** Consume the source until it ends, then keep checking for adjournment until `signal` aborts. */
  run(signal: AbortSignal): Promise<ViewState>;
}

/** Fold a whole source into one state, e.g. to print the final screen of a recorded run. */
export async function replayAll(
  source: CourtEventSource,
  signal: AbortSignal = new AbortController().signal,
): Promise<ViewState> {
  let state = initialViewState;
  for await (const event of source.events(signal)) state = reduceCourtEvent(state, event);
  return state;
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

/** The live view's loop: fold events into state, render, and notice when the court stops. */
export function createWatch(options: WatchOptions): Watch {
  const idleMs = options.idleMs ?? IDLE_ADJOURN_MS;
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? defaultSchedule;
  let state = initialViewState;
  let lastReceivedAt = now();

  const update = (next: ViewState): void => {
    if (next === state) return;
    state = next;
    options.render(state);
  };

  const checkIdle = async (): Promise<void> => {
    if (state.finished || isAdjourned(state)) return;
    if (now() - lastReceivedAt < idleMs) return;
    if (await options.source.isCourtAlive()) return;
    update(markAdjourned(state));
  };

  return {
    state: () => state,
    checkIdle,
    async run(signal) {
      options.render(state);
      const stop = schedule(() => void checkIdle(), options.checkEveryMs ?? IDLE_CHECK_MS);
      try {
        for await (const event of options.source.events(signal)) {
          lastReceivedAt = now();
          update(reduceCourtEvent(state, event));
          if (signal.aborted) break;
        }
        await untilAborted(signal);
      } finally {
        stop();
      }
      return state;
    },
  };
}
