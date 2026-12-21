import { resolve } from 'node:path';

/** The court sits in India: minutes show Indian Standard Time unless told otherwise. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

/** Default runs root, relative to the working directory. */
export const DEFAULT_RUNS_DIR = 'runs';

/** File names inside runs/<date>/<runId>/. */
export const EVENTS_FILE = 'events.jsonl';
export const MINUTES_FILE = 'minutes.md';

/** Environment variables that override the defaults (both optional). */
export const RUNS_DIR_ENV = 'NIGHT_COURT_RUNS_DIR';
export const TIME_ZONE_ENV = 'NIGHT_COURT_TZ';

type Env = Readonly<Record<string, string | undefined>>;

/** Absolute runs root: $NIGHT_COURT_RUNS_DIR, else ./runs. */
export function resolveRunsRoot(env: Env = process.env): string {
  const fromEnv = env[RUNS_DIR_ENV]?.trim();
  return resolve(fromEnv === undefined || fromEnv === '' ? DEFAULT_RUNS_DIR : fromEnv);
}

/** IANA time zone for minutes: $NIGHT_COURT_TZ, else Asia/Kolkata. Throws on an unknown zone. */
export function resolveTimeZone(env: Env = process.env): string {
  const fromEnv = env[TIME_ZONE_ENV]?.trim();
  return assertTimeZone(fromEnv === undefined || fromEnv === '' ? DEFAULT_TIME_ZONE : fromEnv);
}

/** Returns the zone unchanged, or throws a RangeError if Intl does not know it. */
export function assertTimeZone(timeZone: string): string {
  formatterFor(timeZone);
  return timeZone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

interface WallClock {
  date: string;
  clock: string;
}

/** Date (YYYY-MM-DD) and time (HH:MM:SS) of `instant` as seen in `timeZone`. */
export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    parts[part.type] = part.value;
  }
  const { year, month, day, hour, minute, second } = parts;
  return { date: `${year}-${month}-${day}`, clock: `${hour}:${minute}:${second}` };
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A run id or date used as a directory name: no separators, no `..`, no leading dot. */
export function assertPathSegment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value) || value.includes('..')) {
    throw new Error(`${what} "${value}" is not a safe directory name`);
  }
  return value;
}
