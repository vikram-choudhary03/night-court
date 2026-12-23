/**
 * Turns one case into what its page says: the verdict in words, one reason, and the hearing as a
 * few human beats instead of a raw log. Everything comes from the run's events and the case view;
 * nothing is guessed. The raw log stays available, folded, for auditors.
 */
import { dirname } from 'node:path';
import type { CourtEvent } from '../../../../src/contracts/index.js';
import { readEvents } from '../../../../src/log/index.js';
import type { ArgumentView, CaseView } from '../../../../src/reporter/model.js';
import { clean, oneLine } from '../../../../src/reporter/sanitize.js';
import { FIXTURE_EVENTS_PATH } from '../../../../src/tui/source.js';

export type Face = 'safe' | 'needs' | 'exploit' | 'fixed';

export interface Verdict {
  face: Face;
  /** Big word(s): "Ruled safe", "Unsure", "Exploitable", "Fixed". */
  word: string;
  /** Quiet second half of the headline: "waits for your tick", "needs you". */
  tail: string;
  /** "95% sure", or null when no readable confidence exists. */
  sure: string | null;
  /** The one sentence: why. */
  why: string;
  /** The rest of the judge's reasoning, for whoever opens it. */
  more: string;
  /** What the reader should do, one line. */
  todo: string;
}

const percent = (n: number): string => `${Math.round(n * 100)}%`;
const judgeSure = (n: number | null): string | null =>
  n === null ? null : `The judge was ${percent(n)} sure.`;

/** The first sentence of a paragraph (ignores dots inside code, e.g. `a.b`, and "e.g."). */
export function firstSentence(text: string): { first: string; rest: string } {
  const t = text.trim();
  const re = /(?<!\be\.g|\bi\.e|\betc|\bvs)[.!?](?=\s+[A-Z(`'"“])/g;
  const m = re.exec(t);
  if (m === null) return { first: t, rest: '' };
  const end = m.index + 1;
  return { first: t.slice(0, end), rest: t.slice(end).trim() };
}

/** "the defence gave no usable argument", when exactly one side came back empty. */
function silentSide(c: CaseView): string | null {
  const p = sideOf(c.arguments, 'prosecution').empty;
  const d = sideOf(c.arguments, 'defense').empty;
  if (p === d) return null;
  return `the ${p ? 'prosecution' : 'defence'} gave no usable argument`;
}

const ONE_SIDED = /^UNSURE because ([^.]+)\. The judge had said (\w+): (.*)$/s;
const UNREADABLE = 'UNSURE: the judge gave no valid ruling';

export function verdictOf(c: CaseView): Verdict {
  if (c.outcome === 'fixed') {
    const { first, rest } = firstSentence(c.reasoning);
    return {
      face: 'fixed',
      word: 'Fixed',
      tail: 'and SonarQube agrees',
      sure: judgeSure(c.confidence),
      why: first || 'Tirion opened a fix and the SonarQube quality gate passed.',
      more: rest,
      todo: 'Nothing to decide. The merged pull request and the passing gate are the proof.',
    };
  }
  if (c.outcome === 'safe') {
    const { first, rest } = firstSentence(c.reasoning);
    return {
      face: 'safe',
      word: 'Ruled safe',
      tail: 'waits for your tick',
      sure: judgeSure(c.confidence),
      why: first || 'The judge found no way to exploit it.',
      more: rest,
      todo: 'Agree? Tick it on the GitHub docket issue. Nothing is closed until you do.',
    };
  }
  if (c.reasoning.startsWith(UNREADABLE)) {
    return {
      face: 'needs',
      word: 'Unsure',
      tail: 'needs you',
      sure: null,
      why: 'The judge’s answer could not be read, so no ruling was given. Both arguments are below.',
      more: '',
      todo: 'Read both sides, then decide on the GitHub docket issue.',
    };
  }
  const oneSided = ONE_SIDED.exec(c.reasoning);
  if (oneSided !== null) {
    const [, reason = '', leaned = '', said = ''] = oneSided;
    const because = silentSide(c) ?? reason;
    const { first, rest } = firstSentence(said);
    const how = c.confidence === null ? '' : `, ${percent(c.confidence)} sure`;
    return {
      face: 'needs',
      word: 'Unsure',
      tail: 'needs you',
      sure: `The judge leaned ${leaned}${how}, but ${because}, so the court would not rule.`,
      why: first,
      more: rest,
      todo:
        leaned === 'EXPLOITABLE'
          ? 'This one looks real. Read the prosecution, then decide on the GitHub docket issue.'
          : 'Read both sides, then decide on the GitHub docket issue.',
    };
  }
  const { first, rest } = firstSentence(c.reasoning);
  if (c.verdict === 'EXPLOITABLE') {
    return {
      face: 'exploit',
      word: 'Exploitable',
      tail: c.prNumbers.length > 0 ? 'and the fix did not pass' : 'needs a fix',
      sure: judgeSure(c.confidence),
      why: first || 'The judge found a way to exploit it.',
      more: rest,
      todo: 'Fix it, or decide on the GitHub docket issue.',
    };
  }
  return {
    face: 'needs',
    word: c.outcome === 'hung' ? 'Hung jury' : 'Unsure',
    tail: 'needs you',
    sure: c.confidence === 0 ? null : judgeSure(c.confidence),
    why: first || 'The court could not decide.',
    more: rest,
    todo: 'Read both sides, then decide on the GitHub docket issue.',
  };
}

export function severityWord(severity: string | null): string {
  if (severity === null) return 'No severity';
  return `${severity[0] ?? ''}${severity.slice(1).toLowerCase()}`;
}

/** Severity drawn as size: the bigger the dot, the worse. */
export function severitySize(severity: string | null): string {
  switch (severity) {
    case 'BLOCKER':
      return 'size-3';
    case 'HIGH':
    case 'CRITICAL':
      return 'size-2.5';
    case 'MEDIUM':
    case 'MAJOR':
      return 'size-2';
    default:
      return 'size-1.5';
  }
}

/** A side's argument with the advocate's "no argument" placeholder recognised. */
export function sideOf(args: readonly ArgumentView[], side: ArgumentView['side']) {
  const a = args.find((x) => x.side === side);
  const empty =
    a === undefined ||
    a.claims.length === 0 ||
    a.claims.every((claim) => /^UNSURE: no valid argument/.test(claim));
  return { argument: empty ? null : a, empty };
}

/* ---------------------------------------------------------------- the hearing, as beats */

export interface Beat {
  at: string;
  who: string;
  text: string;
  /** A quiet trailing note, e.g. a model switch. */
  note: string | null;
}

export interface LogLine {
  at: string;
  agent: string;
  type: string;
  summary: string;
}

const AGENTS: Readonly<Record<string, string>> = {
  investigator: 'Investigator',
  prosecutor: 'Prosecution',
  defender: 'Defence',
  judge: 'Judge',
  clerk: 'Clerk',
  bailiff: 'Bailiff',
  fixer: 'Tirion',
  verifier: 'SonarQube',
  system: 'Court',
  reporter: 'Reporter',
};
const who = (agent: string): string => AGENTS[agent] ?? agent;

let runEvents: Promise<CourtEvent[]> | undefined;

function loadEvents(): Promise<CourtEvent[]> {
  const dir = process.env.NC_RUN_DIR?.trim();
  runEvents ??= readEvents(dir === undefined || dir === '' ? dirname(FIXTURE_EVENTS_PATH) : dir);
  return runEvents;
}

/** This case's events, in order (cost lines excluded: they are bookkeeping). */
export async function caseEvents(c: CaseView): Promise<CourtEvent[]> {
  const events = await loadEvents();
  const runId = events[0]?.runId;
  return events.filter(
    (e) =>
      e.runId === runId && e.caseId !== undefined && clean(e.caseId) === c.id && e.type !== 'cost',
  );
}

export function logLines(events: readonly CourtEvent[]): LogLine[] {
  return events.map((e) => ({
    at: e.ts,
    agent: e.agent,
    type: e.type,
    summary: oneLine(e.summary || e.type, 400),
  }));
}

/** "HTTP 503 after 3 retries" → "was busy". */
function whyModelFailed(reason: string): string {
  if (/\b(503|overload|unavailable|busy)\b/i.test(reason)) return 'was busy';
  if (/\b(429|quota|rate)\b/i.test(reason)) return 'ran out of quota';
  if (/time ?out/i.test(reason)) return 'timed out';
  return 'failed';
}

const FALLBACK = /^(\w+): (\S+) refused \((.*?)\); (?:trying (\S+)|no model left)/;

function quote(text: string, max = 96): string {
  const t = oneLine(text.replaceAll('`', ''), max);
  return `“${t}”`;
}

function argued(summary: string): string {
  const said = summary.replace(/^(prosecution|defen[cs]e):\s*/i, '');
  if (/^UNSURE: no valid argument/.test(said)) return 'Produced no usable argument';
  return `Argued ${quote(said)}`;
}

function ruled(e: CourtEvent, c: CaseView): string {
  const data = (e.data ?? {}) as { verdict?: unknown; confidence?: unknown };
  const verdict = typeof data.verdict === 'string' ? data.verdict : c.verdict;
  const conf = typeof data.confidence === 'number' ? data.confidence : null;
  if (c.reasoning.startsWith(UNREADABLE)) return 'Could not give a readable ruling';
  const oneSided = ONE_SIDED.exec(c.reasoning);
  if (oneSided !== null) {
    const silent = silentSide(c) ?? 'one side gave no usable argument';
    return `Leaned ${oneSided[2] ?? ''}, but ${silent}, so: unsure`;
  }
  const sure = conf === null || conf === 0 ? '' : `, ${percent(conf)} sure`;
  switch (verdict) {
    case 'SAFE':
      return `Ruled safe${sure}`;
    case 'EXPLOITABLE':
      return `Ruled exploitable${sure}`;
    case 'UNSURE':
      return `Ruled unsure${sure}`;
    default:
      return oneLine(e.summary || 'Ruled', 110);
  }
}

/** The hearing as a handful of plain beats. "Started" lines and bookkeeping are dropped. */
export function beatsOf(events: readonly CourtEvent[], c: CaseView): Beat[] {
  const beats: Beat[] = [];
  const pendingNote = new Map<string, string>();
  const add = (e: CourtEvent, text: string, agent = e.agent) => {
    const note = pendingNote.get(agent) ?? null;
    pendingNote.delete(agent);
    const name = who(agent);
    // "SonarQube: issue gone" under a SonarQube label says the name twice.
    const said = text.startsWith(`${name}: `) ? text.slice(name.length + 2) : text;
    const line = said.charAt(0).toUpperCase() + said.slice(1);
    beats.push({ at: e.ts, who: name, text: line, note });
  };

  for (const e of events) {
    const s = clean(e.summary);
    switch (e.type) {
      case 'case.opened':
      case 'step.started':
      case 'heartbeat':
      case 'cost':
        break;
      case 'model.fallback': {
        const m = FALLBACK.exec(s);
        const role = m?.[1] ?? e.agent;
        const note =
          m === null
            ? 'its first model failed; it switched models'
            : m[4] === undefined
              ? `its model ${whyModelFailed(m[3] ?? '')} and no other was left`
              : `first model ${whyModelFailed(m[3] ?? '')}; switched to ${m[4]}`;
        pendingNote.set(role, note);
        break;
      }
      case 'step.completed': {
        if (e.agent === 'bailiff' || e.agent === 'judge') break;
        if (e.agent === 'investigator') {
          const n = /(\d+) evidence item/.exec(s)?.[1];
          add(e, n === undefined ? oneLine(s, 110) : `Gathered ${n} pieces of evidence`);
        } else if (e.agent === 'prosecutor' || e.agent === 'defender') {
          add(e, argued(s));
        } else if (e.agent === 'clerk') {
          const last = beats.at(-1);
          const queued = /queued for a human/i.test(s);
          if (queued && last?.who === 'Judge') last.text += ' → sent to you';
          else add(e, queued ? 'Sent to you' : oneLine(s, 110));
        } else {
          add(e, oneLine(s, 110));
        }
        break;
      }
      case 'handoff':
        if (e.agent === 'prosecutor' || e.agent === 'defender') add(e, argued(s));
        else add(e, oneLine(s, 110));
        break;
      case 'ruling':
        add(e, ruled(e, c));
        break;
      case 'run.crashed_detected':
        add(e, 'The court went down here');
        break;
      case 'step.resumed':
        add(e, 'Back up; resumed from the last checkpoint');
        break;
      default:
        add(e, oneLine(s || e.type, 110));
    }
  }
  // A switch with no later beat still deserves a line.
  for (const [role, note] of pendingNote) {
    const last = events.at(-1);
    if (last !== undefined)
      beats.push({ at: last.ts, who: who(role), text: 'Model trouble', note });
  }
  return beats;
}

const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const IST_SECONDS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export const hhmm = (iso: string): string => IST.format(new Date(iso));
export const hhmmss = (iso: string): string => IST_SECONDS.format(new Date(iso));

/** "Heard 11:46–11:51 IST, 4 min." */
export function heardSpan(events: readonly CourtEvent[]): string | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const secs = Math.max(0, (Date.parse(last.ts) - Date.parse(first.ts)) / 1000);
  const took = secs < 60 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
  return `Heard ${hhmm(first.ts)}–${hhmm(last.ts)} IST, ${took}`;
}
