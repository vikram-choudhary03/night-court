/**
 * The two most human parts of the morning report, as plain data the home page can draw:
 *
 *  - the case of the night: the one hearing worth reading over coffee, told as a short court
 *    transcript with each side's real words (trimmed, never invented);
 *  - the court's confession: what went wrong overnight, one short line per trouble, with the plain
 *    truth kept alongside for whoever wants it.
 *
 * Everything is derived from the run view. When something is missing (an argument never came back,
 * the judge's answer could not be read) the transcript says so instead of filling the gap.
 */
import type { ArgumentView, CaseView, Stats } from '../../../src/reporter/model.js';
import { hm, type NightView, type TroubleKind } from '../../../src/reporter/night.js';
import { oneLine } from '../../../src/reporter/sanitize.js';
import { firstSentence, hhmm, sideOf, verdictOf, type Face } from '../components/case/story';
import { disclosureFor } from './disclosures';

/* ---------------------------------------------------------------- picking the case */

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  BLOCKER: 5,
  CRITICAL: 4,
  HIGH: 4,
  MAJOR: 3,
  MEDIUM: 3,
  MINOR: 2,
  LOW: 2,
  INFO: 1,
};

export const severityRank = (severity: string | null): number =>
  severity === null ? 0 : (SEVERITY_RANK[severity.toUpperCase()] ?? 0);

const waitsForYou = (c: CaseView): boolean => c.outcome === 'needs_human' || c.outcome === 'hung';

/** The judge said EXPLOITABLE but the court overrode it (e.g. a one-sided hearing). */
export const leanedExploitable = (c: CaseView): boolean =>
  waitsForYou(c) && /The judge had said EXPLOITABLE\b/.test(c.reasoning);

/** Worst first, then the surer judge, then the one with more argued on it. */
function byDrama(a: CaseView, b: CaseView): number {
  return (
    severityRank(b.severity) - severityRank(a.severity) ||
    (b.confidence ?? 0) - (a.confidence ?? 0) ||
    b.arguments.length - a.arguments.length
  );
}

/**
 * The case of the night: a case the judge thought was exploitable but could not rule on, else the
 * worst case waiting for you, else a fix, else the surest "safe". Null when the night had no cases.
 */
export function pickCaseOfTheNight(cases: readonly CaseView[]): CaseView | null {
  const tiers: ((c: CaseView) => boolean)[] = [
    leanedExploitable,
    (c) => waitsForYou(c) || c.verdict === 'EXPLOITABLE',
    (c) => c.outcome === 'fixed',
    (c) => c.outcome === 'safe',
  ];
  for (const inTier of tiers) {
    const pick = cases.filter(inTier).toSorted(byDrama)[0];
    if (pick !== undefined) return pick;
  }
  return cases[0] ?? null;
}

/* ---------------------------------------------------------------- the transcript */

export type Role = 'prosecutor' | 'defender' | 'judge' | 'court';

export interface Stance {
  word: string;
  face: Face;
}

export interface TranscriptLine {
  role: Role;
  /** What was said, trimmed to a sentence or two. `backticks` mark code. */
  text: string;
  /** True when words were left out (the full record is on the case page). */
  cut: boolean;
  /** True when this line reports that nothing usable was said. */
  silent: boolean;
  /** The judge's lean, stamped beside the line: "Leaned exploitable". */
  stance: Stance | null;
  /** "95% sure", when a confidence was given. */
  sure: string | null;
}

export interface CaseOfTheNight {
  case: CaseView;
  /** One line on why this case leads the morning. */
  hook: string;
  /** The rule title without its trailing full stop. */
  title: string;
  /** "src/x.py:13". */
  where: string | null;
  /** The flagged code line itself, e.g. "verify=False". */
  codeLine: string | null;
  lines: TranscriptLine[];
  stamp: Stance;
  /** Honest note when we put the flagged code there ourselves. */
  planted: string | null;
}

/** Drops a trailing unmatched backtick so a cut never leaves half a code span. */
function balanceTicks(text: string): string {
  if ((text.split('`').length - 1) % 2 === 0) return text;
  const at = text.lastIndexOf('`');
  return text.slice(0, at) + text.slice(at + 1);
}

/**
 * At most two sentences and `max` characters, cut at a word with an ellipsis. Says whether
 * anything was left out.
 */
export function clip(raw: string, max = 170): { text: string; cut: boolean } {
  const whole = raw.replace(/\s+/g, ' ').trim();
  const one = firstSentence(whole);
  let text = one.first;
  if (one.rest !== '') {
    const two = firstSentence(one.rest).first;
    if (text.length + two.length + 1 <= max) text = `${text} ${two}`;
  }
  if (text.length > max) {
    const room = text.slice(0, max - 1);
    const space = room.lastIndexOf(' ');
    text = `${(space > max * 0.6 ? room.slice(0, space) : room).replace(/[\s,;:(–-]+$/, '')}…`;
  }
  text = balanceTicks(text);
  return { text, cut: text.replaceAll('`', '').length < whole.replaceAll('`', '').length };
}

/** The flagged line of code, as a short chip: "verify=False". */
export function codeLineOf(c: CaseView): string | null {
  const s = c.flagged;
  if (s === null) return null;
  const lines = s.code.split('\n');
  const index = c.line === null ? 0 : c.line - s.startLine;
  const line = (lines[index] ?? lines[0] ?? '').trim().replace(/[,;]$/, '');
  if (line === '') return null;
  return line.length > 56 ? `${line.slice(0, 55).trimEnd()}…` : line;
}

const ROLE_OF_SIDE = { prosecution: 'prosecutor', defense: 'defender' } as const;

/** Why a side said nothing, from what the case's own log recorded about its model. */
export function silenceOf(c: CaseView, side: ArgumentView['side']): string {
  const role = ROLE_OF_SIDE[side];
  const refusal = c.timeline.find(
    (t) => t.agent === role && t.summary.startsWith(`${role}: `) && / refused \(/.test(t.summary),
  );
  const why = refusal?.summary ?? '';
  if (/\b(429|quota|rate)\b/i.test(why))
    return `No argument came back: the ${role}’s model ran out of free quota.`;
  if (/\b(503|overload|unavailable|busy)\b/i.test(why))
    return `No argument came back: the ${role}’s model was busy.`;
  return `No argument came back: the ${role}’s model replied, but not with a usable argument.`;
}

const line = (role: Role, text: string, patch: Partial<TranscriptLine> = {}): TranscriptLine => ({
  role,
  text,
  cut: false,
  silent: false,
  stance: null,
  sure: null,
  ...patch,
});

function sideLines(c: CaseView, side: ArgumentView['side']): TranscriptLine[] {
  const role = ROLE_OF_SIDE[side];
  const { argument } = sideOf(c.arguments, side);
  if (argument === undefined || argument === null) {
    return [line(role, silenceOf(c, side), { silent: true })];
  }
  const said = [argument.claims[0], argument.attackPath ?? argument.claims[1]].filter(
    (x): x is string => x !== undefined && x !== null && x.trim() !== '',
  );
  const more = argument.claims.length > (argument.attackPath === null ? 2 : 1);
  return said.map((s, i) => {
    const { text, cut } = clip(s);
    return line(role, text, { cut: cut || (more && i === said.length - 1) });
  });
}

const pct = (n: number): string => `${Math.round(n * 100)}% sure`;

const FACE_OF: Readonly<Record<string, Face>> = {
  EXPLOITABLE: 'exploit',
  SAFE: 'safe',
  UNSURE: 'needs',
};

function judgeLines(c: CaseView): TranscriptLine[] {
  if (c.reasoning.startsWith('UNSURE: the judge gave no valid ruling')) {
    return [
      line('judge', 'The judge’s answer could not be read, so no ruling was given.', {
        silent: true,
      }),
    ];
  }
  const v = verdictOf(c);
  const leaned = /The judge had said (\w+)/.exec(c.reasoning)?.[1];
  const sure = c.confidence === null || c.confidence === 0 ? null : pct(c.confidence);
  const stance: Stance =
    leaned === undefined
      ? { word: v.word, face: v.face }
      : { word: `Leaned ${leaned.toLowerCase()}`, face: FACE_OF[leaned] ?? 'needs' };
  const { text, cut } = clip(v.why);
  const lines = [line('judge', text, { cut: cut || v.more !== '', stance, sure })];
  if (leaned !== undefined) {
    lines.push(line('court', `${silentSide(c)} never made a case, so the court would not rule.`));
  }
  return lines;
}

/** "The defence", "The prosecution", or "One side" when it cannot tell. */
function silentSide(c: CaseView): string {
  const p = sideOf(c.arguments, 'prosecution').empty;
  const d = sideOf(c.arguments, 'defense').empty;
  return p === d ? 'One side' : p ? 'The prosecution' : 'The defence';
}

export function stampOf(c: CaseView): Stance {
  if (c.outcome === 'fixed') return { word: 'Fixed', face: 'fixed' };
  if (c.outcome === 'safe') return { word: 'Waits for your tick', face: 'safe' };
  return { word: 'Over to you', face: 'needs' };
}

/** One line on why this case leads the morning. */
export function hookOf(c: CaseView): string {
  if (leanedExploitable(c))
    return `The judge thought this one was real. ${silentSide(c)} never made a case.`;
  if (c.outcome === 'fixed') return 'Found overnight, fixed, and SonarQube agrees.';
  if (c.outcome === 'safe') return 'The court’s surest call of the night.';
  return 'The worst case the court could not settle on its own.';
}

export function caseOfTheNight(cases: readonly CaseView[]): CaseOfTheNight | null {
  const c = pickCaseOfTheNight(cases);
  if (c === null) return null;
  return {
    case: c,
    hook: hookOf(c),
    title: c.title.trim().replace(/\.$/, ''),
    where: c.file === null ? null : c.line === null ? c.file : `${c.file}:${c.line}`,
    codeLine: codeLineOf(c),
    lines: [...sideLines(c, 'prosecution'), ...sideLines(c, 'defense'), ...judgeLines(c)],
    stamp: stampOf(c),
    planted: disclosureFor(c.file),
  };
}

/* ---------------------------------------------------------------- the confession */

/** How much a trouble cost the reader: red lands on your desk, amber lost time, yellow absorbed. */
export type Level = 'red' | 'amber' | 'yellow';

export const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  red: 'Lands on you',
  amber: 'Cost time',
  yellow: 'Absorbed',
};

/** A real line from the run that shows the trouble, and where it came from. */
export interface Exhibit {
  quote: string;
  source: string;
}

export interface Admission {
  kind: TroubleKind;
  /** The big figure: a count, or a duration for an outage. */
  big: string;
  /** What the figure is out of: "of 48 rulings". */
  of: string;
  /** The dry one-liner that follows the figure: "times the judge mumbled." */
  line: string;
  /** First person, unhedged: what we did wrong. */
  admit: string;
  level: Level;
  /** Why it matters to the reader. */
  matters: string;
  example: Exhibit | null;
  /** The plain truth and what the court did, as the reporter wrote them. */
  title: string;
  handled: string;
}

/** The parts of the run view the confession reads. */
export interface ConfessionInput {
  cases: readonly CaseView[];
  night: Pick<NightView, 'troubles' | 'downSeconds' | 'gaps' | 'openReasons'>;
  stats: Pick<Stats, 'durationSeconds' | 'agents' | 'watchChecks'>;
}

interface Facts {
  n: number;
  cases: number;
  open: number;
  calls: number;
  models: number;
  checks: number;
}

type Wit = (f: Facts) => Omit<Admission, 'kind' | 'big' | 'example' | 'title' | 'handled'>;

const s = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const deskShare = (f: Facts): string =>
  f.open > 0
    ? `${s(f.n, 'This is', `These ${f.n} are`)} part of the ${f.open} on your desk.`
    : 'Each one is on your desk.';

const WIT: Readonly<Record<Exclude<TroubleKind, 'restart'>, Wit>> = {
  unreadable: (f) => ({
    of: `of ${f.cases} rulings`,
    line: `${s(f.n, 'time', 'times')} the judge mumbled.`,
    admit: 'We couldn’t read the judge’s answer, so we didn’t guess a verdict.',
    level: 'red',
    matters: deskShare(f),
  }),
  one_sided: (f) => ({
    of: `of ${f.cases} hearings`,
    line: `${s(f.n, 'hearing', 'hearings')} where one side never showed up.`,
    admit: `We let ${f.n} ${s(f.n, 'hearing', 'hearings')} go ahead with only one side heard.`,
    level: 'red',
    matters: deskShare(f),
  }),
  hung: (f) => ({
    of: `of ${f.cases} cases`,
    line: `${s(f.n, 'hung jury', 'hung juries')}.`,
    admit: 'Our fix failed the quality gate even after appeal.',
    level: 'red',
    matters: 'Nothing was merged. The pull request waits for you.',
  }),
  not_reached: (f) => ({
    of: `of ${f.cases} cases`,
    line: `${s(f.n, 'case', 'cases')} the court never got to rule on.`,
    admit: 'We ran out of night before ruling on these.',
    level: 'red',
    matters: deskShare(f),
  }),
  gate_failed: (f) => ({
    of: `of ${f.cases} cases`,
    line: `${s(f.n, 'fix', 'fixes')} the quality gate sent back.`,
    admit: 'We wrote fixes that SonarQube rejected.',
    level: 'amber',
    matters: 'None of them were merged.',
  }),
  sonar_unreachable: (f) => ({
    of: `of ${f.checks} watch checks`,
    line: `${s(f.n, 'time', 'times')} SonarQube didn’t pick up.`,
    admit: 'We couldn’t reach SonarQube when we checked for new issues.',
    level: 'amber',
    matters: 'A new issue could have been seen one poll late.',
  }),
  model_busy: (f) => ({
    of: `of ${f.calls} model calls`,
    line: `${s(f.n, 'time', 'times')} an AI model said “busy”.`,
    admit: `Our first-choice models turned us away ${f.n} ${s(f.n, 'time', 'times')}.`,
    level: 'yellow',
    matters: 'It cost time, not cases: every refused call went to a backup model.',
  }),
  quota: (f) => ({
    of: `of ${f.models} models used`,
    line: `${s(f.n, 'model', 'models')} ran out of free quota.`,
    admit: 'We spent a model’s whole free daily quota.',
    level: 'yellow',
    matters: 'One fewer model to fall back on for the rest of the night.',
  }),
};

const FALLBACK = /^(\w+): (\S+) refused \((.*?)\)/;

/** The first model refusal in any case's log whose reason matches. */
function refusal(cases: readonly CaseView[], reason: RegExp): Exhibit | null {
  for (const c of cases) {
    for (const t of c.timeline) {
      const m = FALLBACK.exec(t.summary);
      if (m !== null && reason.test(m[3] ?? '')) {
        return { quote: m[3] ?? '', source: `${m[2] ?? 'a model'}, to the ${m[1] ?? 'court'}` };
      }
    }
  }
  return null;
}

const where = (c: CaseView): string => {
  const name = c.file?.split('/').at(-1) ?? c.id;
  return c.line === null ? name : `${name}:${c.line}`;
};

function exhibitOf(kind: TroubleKind, input: ConfessionInput): Exhibit | null {
  const reasons = input.night.openReasons;
  const firstOpen = input.cases.find((c) => reasons[c.id] === kind);
  switch (kind) {
    case 'unreadable':
      return firstOpen === undefined
        ? null
        : {
            quote: oneLine(firstOpen.reasoning, 120),
            source: `the court’s record, ${where(firstOpen)}`,
          };
    case 'one_sided': {
      if (firstOpen === undefined) return null;
      const side = sideOf(firstOpen.arguments, 'defense').empty ? 'defense' : 'prosecution';
      const said = firstOpen.arguments.find((a) => a.side === side)?.claims[0];
      const role = ROLE_OF_SIDE[side];
      return said === undefined
        ? null
        : { quote: oneLine(said, 120), source: `the ${role}, ${where(firstOpen)}` };
    }
    case 'model_busy':
      return refusal(input.cases, /\b(503|overload|unavailable|busy)\b/i);
    case 'quota':
      return refusal(input.cases, /\bquota\b/i) ?? refusal(input.cases, /\b429\b/);
    case 'restart': {
      const gap = input.night.gaps[0];
      return gap === undefined
        ? null
        : {
            quote: `Last word ${hhmm(gap.from)} IST, next word ${hhmm(gap.to)} IST.`,
            source: 'the event log',
          };
    }
    default:
      return null;
  }
}

const LEVEL_ORDER: Readonly<Record<Level, number>> = { red: 0, amber: 1, yellow: 2 };

/** Each trouble as a short admission with its denominator and a real exhibit, worst for you first. */
export function confessionOf(input: ConfessionInput): Admission[] {
  const { night, stats, cases } = input;
  const base = {
    cases: cases.length,
    open: cases.filter(waitsForYou).length,
    calls: stats.agents.reduce((sum, a) => sum + a.calls, 0),
    models: new Set(stats.agents.flatMap((a) => a.models)).size,
    checks: stats.watchChecks,
  };
  return night.troubles
    .map((t): Admission => {
      const example = exhibitOf(t.kind, input);
      const plain = { kind: t.kind, example, title: t.title, handled: t.handled };
      if (t.kind === 'restart') {
        const out = night.downSeconds > 0;
        return {
          ...plain,
          big: out ? hm(night.downSeconds) : String(t.count),
          of: out
            ? `offline, of ${hm(stats.durationSeconds)}`
            : `${s(t.count, 'restart', 'restarts')}`,
          line: out
            ? `with the lights out${t.count > 1 ? `, over ${t.count} outages` : ''}.`
            : `${s(t.count, 'time', 'times')} the court went down.`,
          admit: `We went down ${s(t.count, 'once', `${t.count} times`)} and stayed down until restarted.`,
          level: 'amber',
          matters: 'Work paused, then resumed from the last saved step.',
        };
      }
      return { ...plain, big: String(t.count), ...WIT[t.kind]({ ...base, n: t.count }) };
    })
    .toSorted((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

/** "Five things went wrong. All of them are below, with the evidence." */
export function confessionLede(n: number): string {
  if (n === 0) return 'Nothing went wrong last night. The event log agrees.';
  const word = WORDS[n] ?? String(n);
  return `${word} ${n === 1 ? 'thing' : 'things'} went wrong. Each comes with the evidence.`;
}
