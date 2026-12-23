/**
 * Honest notes about cases whose flagged code we put there ourselves, e.g. a deliberately
 * vulnerable helper committed to the fork to test the fix path. Keyed by repository file path, so a
 * note follows every case flagged in that file. The notes live in data/disclosures.json.
 */
import notes from '../data/disclosures.json';

export type Disclosures = Readonly<Record<string, string>>;

/** Keeps only string notes with a non-empty path, so a bad edit to the JSON cannot break a page. */
export function parseDisclosures(raw: unknown): Disclosures {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [path, note] of Object.entries(raw)) {
    const key = path.trim().replace(/^\.?\//, '');
    if (key !== '' && typeof note === 'string' && note.trim() !== '') out[key] = note.trim();
  }
  return out;
}

const DISCLOSURES = parseDisclosures(notes);

/** The note for a case's file, or null when there is none. */
export function disclosureFor(
  file: string | null,
  disclosures: Disclosures = DISCLOSURES,
): string | null {
  if (file === null) return null;
  const key = file.trim().replace(/^\.?\//, '');
  return Object.hasOwn(disclosures, key) ? (disclosures[key] ?? null) : null;
}
