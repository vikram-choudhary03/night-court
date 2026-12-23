import { z } from 'zod';
import type { CourtEvent } from '../contracts/index.js';
import type { CaseView } from './model.js';
import { clean } from './sanitize.js';

/**
 * The night as a story: what went wrong (the report must admit it) and when things happened (the
 * hour-by-hour strip). Everything here is derived from the event log and the case views; nothing is
 * guessed.
 */

/** Why a case was left for a person, in the words the report uses. */
export type OpenReason =
  | 'unreadable'
  | 'one_sided'
  | 'conceded'
  | 'no_attack_path'
  | 'low_confidence'
  | 'court_unsure'
  | 'hung'
  | 'not_reached'
  | 'fix_failed';

export const OPEN_REASON_LABELS: Readonly<Record<OpenReason, string>> = {
  unreadable: 'Judge’s answer unreadable',
  one_sided: 'One-sided hearing',
  conceded: 'Prosecution conceded',
  no_attack_path: 'No attack path shown',
  low_confidence: 'Low confidence',
  court_unsure: 'Court unsure',
  hung: 'Hung jury',
  not_reached: 'No ruling reached',
  fix_failed: 'Fix did not hold',
};

/** Prefixes the court writes into a ruling's reasoning when it overrides or replaces the judge. */
const REASON_PREFIXES: readonly (readonly [string, OpenReason])[] = [
  ['UNSURE: the judge gave no valid ruling', 'unreadable'],
  ['UNSURE because one side produced no valid argument', 'one_sided'],
  ['UNSURE because the prosecution conceded', 'conceded'],
  ['UNSURE because the prosecution showed no attack path', 'no_attack_path'],
  ['UNSURE because confidence is below', 'low_confidence'],
];

/** Why a case that is not fixed or safe is waiting for a person. */
export function openReason(c: CaseView, rulingReasoning: string): OpenReason {
  if (c.outcome === 'hung') return 'hung';
  if (c.verdict === null) return 'not_reached';
  const match = REASON_PREFIXES.find(([prefix]) => rulingReasoning.startsWith(prefix));
  if (match !== undefined) return match[1];
  if (c.verdict === 'EXPLOITABLE' || c.prNumbers.length > 0) return 'fix_failed';
  return 'court_unsure';
}

export type TroubleKind =
  | 'unreadable'
  | 'one_sided'
  | 'model_busy'
  | 'quota'
  | 'restart'
  | 'gate_failed'
  | 'hung'
  | 'sonar_unreachable'
  | 'not_reached';

export interface Trouble {
  kind: TroubleKind;
  count: number;
  /** One short sentence: what went wrong. */
  title: string;
  /** What the court did about it. */
  handled: string;
}

export type MarkKind = 'fixed' | 'safe' | 'unsure' | 'exploitable' | 'outage' | 'restart' | 'watch';

/** One dot on the hour-by-hour strip. */
export interface NightMark {
  at: string;
  kind: MarkKind;
  label: string;
  /** The case's severity (BLOCKER, HIGH, MEDIUM, LOW…), for rulings and fixes of a known case. */
  severity?: string;
}

export interface NightView {
  troubles: Trouble[];
  marks: NightMark[];
  /** Cases first opened by the keep-watch, after the docket was done. */
  caughtOnWatch: number;
  /** Case id → why it waits for a person (only for cases that do). */
  openReasons: Record<string, OpenReason>;
  /** Spans when the court was down: from its last event before a crash to the resume. */
  gaps: NightGap[];
  /** Total seconds the court was down. */
  downSeconds: number;
}

export interface NightGap {
  from: string;
  to: string;
  seconds: number;
}

/** Each detected crash: the silence between the last event before it and the resume itself. */
export function downtime(events: readonly CourtEvent[]): NightGap[] {
  const gaps: NightGap[] = [];
  events.forEach((e, i) => {
    const before = events[i - 1];
    if (e.type !== 'run.crashed_detected' || before === undefined) return;
    const seconds = Math.round((Date.parse(e.ts) - Date.parse(before.ts)) / 1000);
    if (seconds > 0) gaps.push({ from: before.ts, to: e.ts, seconds });
  });
  return gaps;
}

/** "1h 21m", "45m", "2h": a duration in seconds, to the minute. */
export function hm(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  if (h === 0) return `${minutes}m`;
  return minutes % 60 === 0 ? `${h}h` : `${h}h ${minutes % 60}m`;
}

const FallbackDataSchema = z.object({
  role: z.string().optional(),
  from: z.string().min(1),
  to: z.string().optional(),
  reason: z.string().optional(),
});

const RulingDataSchema = z.object({
  verdict: z.enum(['EXPLOITABLE', 'SAFE', 'UNSURE']).optional(),
  reasoning: z.string().optional(),
});

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "gemma-4 (×24), gemini-3.5-flash (×3)": the models that refused, busiest first. */
function busiest(counts: ReadonlyMap<string, number>, limit = 2): string {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([model, n]) => `${model} (×${n})`)
    .join(', ');
}

function fallbackTroubles(events: readonly CourtEvent[]): Trouble[] {
  const busy = new Map<string, number>();
  const quota = new Map<string, number>();
  const rescuers = new Set<string>();
  for (const event of events) {
    if (event.type !== 'model.fallback') continue;
    const data = FallbackDataSchema.safeParse(event.data ?? {});
    if (!data.success) continue;
    const from = clean(data.data.from);
    const target = /quota/i.test(data.data.reason ?? '') ? quota : busy;
    target.set(from, (target.get(from) ?? 0) + 1);
    if (data.data.to !== undefined) rescuers.add(clean(data.data.to));
  }
  const takers = [...rescuers].sort((a, b) => a.localeCompare(b)).join(', ');
  const handled =
    takers === ''
      ? 'The court moved to the next model of the chain and carried on.'
      : `The court switched to ${takers} and carried on; no case was lost to it.`;
  const out: Trouble[] = [];
  const busyCount = [...busy.values()].reduce((a, b) => a + b, 0);
  if (busyCount > 0) {
    out.push({
      kind: 'model_busy',
      count: busyCount,
      title: `AI models refused ${plural(busyCount, 'call')} (busy or rate-limited): ${busiest(busy)}.`,
      handled,
    });
  }
  const quotaCount = [...quota.values()].reduce((a, b) => a + b, 0);
  if (quotaCount > 0) {
    out.push({
      kind: 'quota',
      count: quotaCount,
      title: `${busiest(quota)} ran out of its daily free quota.`,
      handled: 'That model was skipped for the rest of the night instead of being retried.',
    });
  }
  return out;
}

function rulingReasoning(events: readonly CourtEvent[], caseId: string): string {
  const ruling = events.findLast((e) => e.caseId === caseId && e.type === 'ruling');
  return RulingDataSchema.safeParse(ruling?.data ?? {}).data?.reasoning ?? '';
}

function advocateFailures(events: readonly CourtEvent[]): string {
  const sides = new Map<string, number>();
  for (const e of events) {
    if (e.type !== 'step.completed') continue;
    if (e.agent !== 'prosecutor' && e.agent !== 'defender') continue;
    if (!e.summary.startsWith('UNSURE: no valid argument')) continue;
    sides.set(e.agent, (sides.get(e.agent) ?? 0) + 1);
  }
  const names = { prosecutor: 'Agent Prosecutor', defender: 'Agent Defender' } as const;
  return [...sides.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([agent, n]) => `${names[agent as keyof typeof names]} ×${n}`)
    .join(', ');
}

function caseTroubles(
  events: readonly CourtEvent[],
  reasons: ReadonlyMap<string, OpenReason>,
): Trouble[] {
  const count = (reason: OpenReason) => [...reasons.values()].filter((r) => r === reason).length;
  const out: Trouble[] = [];
  const unreadable = count('unreadable');
  if (unreadable > 0) {
    out.push({
      kind: 'unreadable',
      count: unreadable,
      title: `The judge’s answer could not be read in ${plural(unreadable, 'case')}: the model replied, but not with a valid ruling.`,
      handled: 'The court did not guess. Each one is on your desk as UNSURE.',
    });
  }
  const oneSided = count('one_sided');
  if (oneSided > 0) {
    const who = advocateFailures(events);
    out.push({
      kind: 'one_sided',
      count: oneSided,
      title: `${plural(oneSided, 'hearing was', 'hearings were')} one-sided: an advocate’s model gave no usable argument${who === '' ? '' : ` (${who})`}.`,
      handled: 'A verdict heard from one side only is not trusted, so each went to you as UNSURE.',
    });
  }
  const hung = count('hung');
  if (hung > 0) {
    out.push({
      kind: 'hung',
      count: hung,
      title: `${plural(hung, 'fix', 'fixes')} by Tirion failed SonarQube’s quality gate even after appeal (hung jury).`,
      handled: 'Nothing was merged. The pull requests are left open for you.',
    });
  }
  const notReached = count('not_reached');
  if (notReached > 0) {
    out.push({
      kind: 'not_reached',
      count: notReached,
      title: `${plural(notReached, 'case')} ended without a ruling.`,
      handled: 'Queued for you; a later night hears it again.',
    });
  }
  return out;
}

function runTroubles(
  events: readonly CourtEvent[],
  restarts: number,
  downSeconds: number,
): Trouble[] {
  const out: Trouble[] = [];
  const failedGates = events.filter((e) => e.type === 'verify.failed').length;
  if (failedGates > 0) {
    out.push({
      kind: 'gate_failed',
      count: failedGates,
      title: `${plural(failedGates, 'fix attempt')} failed SonarQube’s quality gate.`,
      handled: 'Failed fixes are never merged: Tirion was sent back to try again, at most twice.',
    });
  }
  if (restarts > 0) {
    out.push({
      kind: 'restart',
      count: restarts,
      title:
        downSeconds > 0
          ? `The court went down ${plural(restarts, 'time')} and was offline for ${hm(downSeconds)}.`
          : `The court went down ${plural(restarts, 'time')} during the night.`,
      handled:
        'It was restarted and came back at its last saved step. No finished step was done twice.',
    });
  }
  const blind = events.filter(
    (e) => e.type === 'heartbeat' && e.summary.includes('could not be read'),
  ).length;
  if (blind > 0) {
    out.push({
      kind: 'sonar_unreachable',
      count: blind,
      title: `SonarQube could not be reached on ${plural(blind, 'watch check')}.`,
      handled: 'The watch tried again on the next poll.',
    });
  }
  return out;
}

const TROUBLE_ORDER: readonly TroubleKind[] = [
  'hung',
  'gate_failed',
  'unreadable',
  'one_sided',
  'not_reached',
  'restart',
  'model_busy',
  'quota',
  'sonar_unreachable',
];

function markOf(event: CourtEvent): NightMark | undefined {
  const label = clean(event.summary);
  switch (event.type) {
    case 'ruling': {
      const verdict = RulingDataSchema.safeParse(event.data ?? {}).data?.verdict;
      if (verdict === 'SAFE') return { at: event.ts, kind: 'safe', label };
      if (verdict === 'EXPLOITABLE') return { at: event.ts, kind: 'exploitable', label };
      return { at: event.ts, kind: 'unsure', label };
    }
    case 'verify.passed':
      return { at: event.ts, kind: 'fixed', label };
    case 'model.fallback':
      return { at: event.ts, kind: 'outage', label };
    case 'run.crashed_detected':
    case 'step.resumed':
      return { at: event.ts, kind: 'restart', label };
    case 'heartbeat':
      return event.caseId === undefined ? { at: event.ts, kind: 'watch', label } : undefined;
    default:
      return undefined;
  }
}

/** Builds the story of the night from the run's events and its case views. */
export function buildNight(
  events: readonly CourtEvent[],
  cases: readonly CaseView[],
  restarts: number,
): NightView {
  const reasons = new Map<string, OpenReason>();
  for (const c of cases) {
    if (c.outcome === 'fixed' || c.outcome === 'safe') continue;
    reasons.set(c.id, openReason(c, rulingReasoning(events, c.id) || c.reasoning));
  }
  const gaps = downtime(events);
  const downSeconds = gaps.reduce((sum, g) => sum + g.seconds, 0);
  const troubles = [
    ...caseTroubles(events, reasons),
    ...fallbackTroubles(events),
    ...runTroubles(events, restarts, downSeconds),
  ].sort((a, b) => TROUBLE_ORDER.indexOf(a.kind) - TROUBLE_ORDER.indexOf(b.kind));
  const firstWatch = events.find((e) => e.type === 'heartbeat' && e.caseId === undefined);
  const caughtOnWatch =
    firstWatch === undefined
      ? 0
      : events.filter((e) => e.type === 'case.opened' && e.ts >= firstWatch.ts).length;
  const severities = new Map(
    cases.flatMap((c) => (c.severity === null ? [] : [[c.id, c.severity] as const])),
  );
  const marks = events.flatMap((e) => {
    const mark = markOf(e);
    if (mark === undefined) return [];
    const severity = e.caseId === undefined ? undefined : severities.get(e.caseId);
    return severity === undefined || mark.kind === 'outage' ? [mark] : [{ ...mark, severity }];
  });
  return {
    troubles,
    marks,
    caughtOnWatch,
    openReasons: Object.fromEntries(reasons),
    gaps,
    downSeconds,
  };
}
