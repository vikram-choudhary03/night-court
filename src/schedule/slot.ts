/** When the court sits: 22:00 Asia/Kolkata. India has no daylight saving, so that is 16:30 UTC. */
const SLOT_UTC_MS = (16 * 60 + 30) * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** A night may still start this long after 22:00 (until 04:00 IST); later it is skipped. */
export const NIGHT_WINDOW_MS = 6 * 60 * 60 * 1000;

/** The most recent 22:00 IST at or before `now`. */
export function latestSlot(now: Date): Date {
  const since = (((now.getTime() - SLOT_UTC_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  return new Date(now.getTime() - since);
}

export function withinNightWindow(now: Date, slot: Date): boolean {
  return now.getTime() - slot.getTime() < NIGHT_WINDOW_MS;
}
