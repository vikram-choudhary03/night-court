import type { Spec } from '@json-render/tui';
import type { CaseStep } from '../contracts/index.js';
import {
  isPaused,
  outcomeLabel,
  plainFailure,
  ruleTitle,
  severityShort,
  shortFile,
} from './labels.js';
import type { AgentName } from '../contracts/index.js';
import {
  FINAL_STATUSES,
  type AgentActivity,
  type DocketEntry,
  type FeedItem,
  type ViewState,
} from './state.js';

/** What the screen knows besides the events: where it runs and what the run aims for. */
export interface ViewContext {
  /** `owner/name` of the repository the court judges, e.g. from TARGET_GH_REPO. */
  readonly repo?: string;
  /** The run's target length in hours (`--min-hours`), for the progress line. */
  readonly targetHours?: number;
  /** Terminal width; wide screens get a file column in the docket. */
  readonly columns?: number;
  /** Terminal height; tall screens also get the agents panel. */
  readonly rows?: number;
  /** A case the viewer picked with the arrow keys; unset follows the case in court. */
  readonly selectedCaseId?: string;
  /** How many lines the case panel's text is scrolled down; unset or 0 is the fitted layout. */
  readonly caseScroll?: number;
}

const BANNER_TONES = { info: 'primary', warn: 'destructive', done: 'success' } as const;

/** Points the cases-per-hour sample covers across the run. */
export const SPARKLINE_POINTS = 40;

/** From this width on, the docket also shows each case's file. */
export const WIDE_COLUMNS = 110;

/** From this height on, the screen also shows what each agent is doing. */
export const TALL_ROWS = 34;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const IST_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `14:05` in India time, the time zone the court keeps. */
export function formatIst(ms: number): string {
  return IST_TIME.format(new Date(ms));
}

/** `h:mm:ss` for a duration in ms; negative or missing durations read as zero. */
export function formatDuration(ms: number | undefined): string {
  const total = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** `6h 30m`, `45m`. */
export function formatHours(hours: number): string {
  const minutes = Math.round(hours * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** `950`, `12.3k`, `4.56M`. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

/** Run time from the first to the latest event. */
export function runTimeMs(state: ViewState): number {
  return (state.lastEventAt ?? 0) - (state.startedAt ?? 0);
}

/** Cases that reached a final status. */
export function closedCount(state: ViewState): number {
  return state.docket.filter((entry) => FINAL_STATUSES.has(entry.status)).length;
}

/** Total cases on the docket: the announced total, or the cases seen so far. */
export function totalCount(state: ViewState): number {
  return Math.max(state.totalCases ?? 0, state.docket.length);
}

/**
 * Cases per hour since the run started, sampled at evenly spaced moments from the first to the
 * latest event (the first minute counts as a full minute so one early close does not spike).
 */
export function casesPerHour(state: ViewState, points = SPARKLINE_POINTS): number[] {
  const start = state.startedAt;
  const end = state.lastEventAt;
  if (start === undefined || end === undefined || state.closedAt.length === 0) return [];
  const span = end - start;
  return Array.from({ length: points }, (_, index) => {
    const at = start + (span * (index + 1)) / points;
    const closed = state.closedAt.filter((closedAt) => closedAt <= at).length;
    const hours = Math.max(at - start, MINUTE_MS) / HOUR_MS;
    return Math.round((closed / hours) * 10) / 10;
  });
}

/** How many cases ended each way: the scoreboard tiles. */
export interface Tally {
  readonly heard: number;
  readonly total: number;
  readonly fixed: number;
  readonly safe: number;
  readonly unsure: number;
  readonly exploitable: number;
  readonly paused: number;
  readonly hung: number;
}

export function tally(state: ViewState): Tally {
  const finalWith = (verdict: string) =>
    state.docket.filter(
      (e) => e.verdict === verdict && FINAL_STATUSES.has(e.status) && e.status !== 'fixed',
    ).length;
  return {
    heard: closedCount(state) - state.docket.filter(isPaused).length,
    total: totalCount(state),
    fixed: state.docket.filter((e) => e.status === 'fixed').length,
    safe: finalWith('SAFE'),
    unsure: finalWith('UNSURE'),
    exploitable: state.docket.filter(
      (e) => e.verdict === 'EXPLOITABLE' && !FINAL_STATUSES.has(e.status),
    ).length,
    paused: state.docket.filter(isPaused).length,
    hung: state.docket.filter((e) => e.status === 'hung_jury').length,
  };
}

function docketDone(state: ViewState): boolean {
  return state.docket.length > 0 && closedCount(state) === totalCount(state);
}

function clockText(state: ViewState, context: ViewContext): string {
  if (state.startedAt === undefined) return 'Not started yet';
  const parts = [
    `Running ${formatDuration(runTimeMs(state))}`,
    `started ${formatIst(state.startedAt)} IST`,
  ];
  if (context.targetHours !== undefined && context.targetHours > 0) {
    const share = Math.min(1, runTimeMs(state) / (context.targetHours * HOUR_MS));
    parts.push(`target ${formatHours(context.targetHours)} (${Math.round(share * 100)}% done)`);
  }
  parts.push(`AI tokens ${formatTokens(state.inputTokens + state.outputTokens)}`);
  return parts.join('  ·  ');
}

function statusLine(state: ViewState): { content: string; tone: string } {
  if (state.banner?.tone === 'done' && state.finished) {
    return { content: `■ ${adjournedText(tally(state))}`, tone: BANNER_TONES.done };
  }
  if (state.banner) return { content: state.banner.text, tone: BANNER_TONES[state.banner.tone] };
  if (state.eventCount === 0) return { content: 'Waiting for the court to open...', tone: 'muted' };
  if (docketDone(state) && state.watchPolls > 0 && state.lastWatchAt !== undefined) {
    return {
      content:
        `● Docket done, keeping watch: SonarQube re-checked every 10 min ` +
        `(last ${formatIst(state.lastWatchAt)} IST, ${state.watchPolls} checks)`,
      tone: 'primary',
    };
  }
  const current = state.docket.find((entry) => entry.caseId === state.currentCaseId);
  const now = current ? `: ${ruleTitle(current.rule)} (${shortFile(current.file)})` : '';
  return { content: `● Court in session${now}`, tone: 'success' };
}

const STEPPER: readonly { step: CaseStep; label: string }[] = [
  { step: 'intake', label: 'Issue Fetcher' },
  { step: 'investigate', label: 'Investigator' },
  { step: 'argue', label: 'Arguments' },
  { step: 'judge', label: 'Judge' },
  { step: 'fix', label: 'Tirion fix' },
  { step: 'verify', label: 'SonarQube gate' },
];

/** One step of a case and how far it got. */
export interface StepPart {
  readonly text: string;
  readonly state: 'done' | 'now' | 'paused' | 'todo' | 'note';
}

/** Each step of the case and how far it got: done, now, paused or still to come. */
export function stepperParts(entry: DocketEntry): StepPart[] {
  const at = STEPPER.findIndex((s) => s.step === entry.step);
  const noFix = entry.verdict !== undefined && entry.verdict !== 'EXPLOITABLE';
  const done = FINAL_STATUSES.has(entry.status) && !isPaused(entry);
  const parts = STEPPER.filter(({ step }) => !(noFix && (step === 'fix' || step === 'verify'))).map(
    ({ label }): StepPart => {
      const index = STEPPER.findIndex((s) => s.label === label);
      if (isPaused(entry) && index === at)
        return { text: `${label} ✗ paused`, state: 'paused' as const };
      if (done || index < at) return { text: `${label} ✓`, state: 'done' as const };
      if (index === at) return { text: `${label} …`, state: 'now' as const };
      return { text: `${label} ·`, state: 'todo' as const };
    },
  );
  if (noFix) parts.push({ text: 'no fix needed', state: 'note' });
  return parts;
}

/** `Issue Fetcher ✓ → Investigator ✓ → … → Judge … → Tirion fix ·`: where the case is in the court. */
export function stepperText(entry: DocketEntry): string {
  return stepperParts(entry)
    .map((part) => part.text)
    .join(' → ');
}

function confidenceText(confidence: number | undefined): string {
  return confidence === undefined ? '' : ` (${Math.round(confidence * 100)}% sure)`;
}

/** What happens to the case next, in one sentence. */
function nextText(entry: DocketEntry): string | undefined {
  if (entry.status === 'fixed') return 'Fixed: the PR passed the SonarQube gate and was merged.';
  if (entry.status === 'hung_jury') return 'Hung jury: the fix failed twice, so a human decides.';
  if (isPaused(entry)) return 'Parked for a human (or a later retry); the court moves on.';
  if (entry.status === 'needs_human') {
    return 'Waits in the morning docket for a human to approve with one click.';
  }
  return undefined;
}

/** The fixed top of the case panel: the issue, where it is, and where it stands in the court. */
export function caseHeader(state: ViewState): string {
  const entry = state.docket.find((candidate) => candidate.caseId === state.currentCaseId);
  if (!entry) return 'Waiting for the first case...';
  return [
    `${ruleTitle(entry.rule)}  ·  ${entry.severity ?? '?'}`,
    `${shortFile(entry.file)}  ·  SonarQube rule ${entry.rule}`,
    stepperText(entry),
  ].join('\n');
}

/** Markdown for the case in court: who said what, the verdict, and what happens next. */
export function caseMarkdown(state: ViewState): string {
  const entry = state.docket.find((candidate) => candidate.caseId === state.currentCaseId);
  if (!entry) return '';
  const lines: string[] = [];
  if (entry.prosecution) {
    const who = entry.conceded ? 'Prosecution concedes' : 'Prosecution';
    lines.push(`**${who}:** ${entry.prosecution}`, '');
  }
  if (entry.defense) lines.push(`**Defense:** ${entry.defense}`, '');
  if (entry.verdict) {
    const reason = entry.reasoning ? ` ${entry.reasoning}` : '';
    lines.push(`**Judge: ${entry.verdict}${confidenceText(entry.confidence)}.**${reason}`, '');
  }
  if (entry.prNumber !== undefined) {
    const appeals = entry.appeals > 0 ? `, ${entry.appeals} appeal(s)` : '';
    lines.push(`**Tirion's fix:** PR #${entry.prNumber}${appeals}`, '');
  }
  if (isPaused(entry)) {
    const why = entry.failure ? plainFailure(entry.failure) : 'stopped without a verdict';
    lines.push(`**Paused:** ${why}.`, '');
  }
  if (!entry.prosecution && !entry.verdict && !isPaused(entry)) {
    lines.push('_The investigator is gathering evidence..._', '');
  }
  const next = nextText(entry);
  if (next) lines.push(`→ ${next}`);
  return lines.join('\n').trimEnd();
}

function caseTitle(state: ViewState, id: string | undefined): string {
  const entry = state.docket.find((candidate) => candidate.caseId === id);
  return entry ? ruleTitle(entry.rule) : 'a case';
}

function fallbackText(event: FeedItem['event']): string {
  const role = AGENT_ROSTER.find((agent) => agent.name === event.agent);
  const to = event.data?.['to'];
  const next = typeof to === 'string' ? `switching to ${to}` : 'no backup model is left';
  return `${role?.label ?? 'Agent'}: AI model unavailable, ${next}`;
}

/** One live-feed line: `14:05  Judge ruled SAFE on "Weak hash" (95% sure)`. */
export function feedLine(state: ViewState, item: FeedItem): string {
  const { event } = item;
  const title = `"${caseTitle(state, event.caseId)}"`;
  const text = ((): string => {
    switch (event.type) {
      case 'run.started':
        return `Court opened: ${event.summary.replace(/^night court is in session:\s*/, '')}`;
      case 'case.opened': {
        const entry = state.docket.find((candidate) => candidate.caseId === event.caseId);
        return `Agent Issue Fetcher opened ${title} in ${shortFile(entry?.file)}`;
      }
      case 'ruling': {
        const entry = state.docket.find((candidate) => candidate.caseId === event.caseId);
        const verdict = entry?.verdict ?? event.summary.split(' ')[0] ?? '';
        return `Agent Judge ruled ${verdict} on ${title}`;
      }
      case 'fix.pr_opened':
        return `Agent Fixer (Tirion) opened a fix PR for ${title}`;
      case 'verify.passed':
        return `SonarQube gate passed: fix for ${title} merged`;
      case 'verify.failed':
        return `SonarQube gate failed for ${title}`;
      case 'appeal':
        return `Appeal: Tirion tries ${title} again`;
      case 'hung_jury':
        return `Hung jury on ${title}: goes to a human`;
      case 'run.crashed_detected':
        return 'Crash detected: resuming from the last saved step';
      case 'step.resumed':
        return `Resumed ${title} where it stopped`;
      case 'run.finished':
        return 'Court adjourned';
      case 'model.fallback':
        return fallbackText(event);
      case 'heartbeat':
        return event.caseId === undefined
          ? `Watch check: ${event.summary.replace(/^watch:\s*/, '')}`
          : `Re-checked the merged fix for ${title}`;
      case 'step.completed':
        if (event.agent === 'investigator') return `Agent Investigator: ${event.summary}`;
        if (event.agent === 'prosecutor') {
          return /concedes/i.test(event.summary)
            ? `Agent Prosecutor conceded ${title}`
            : `Agent Prosecutor argued ${title}`;
        }
        if (event.agent === 'defender') return `Agent Defender argued ${title}`;
        return `Paused ${title}: ${plainFailure(event.summary)}`;
      default:
        return event.summary;
    }
  })();
  return `${formatIst(item.at)}  ${text}`;
}

/** The court's agents in the order a case meets them, with their job in plain words. */
export const AGENT_ROSTER: readonly { name: AgentName; label: string; job: string }[] = [
  { name: 'bailiff', label: 'Agent Issue Fetcher', job: 'fetching issues from SonarQube' },
  { name: 'investigator', label: 'Agent Investigator', job: 'reading the code and its callers' },
  { name: 'prosecutor', label: 'Agent Prosecutor', job: 'arguing it can be exploited' },
  { name: 'defender', label: 'Agent Defender', job: 'arguing it is safe' },
  { name: 'judge', label: 'Agent Judge', job: 'weighing both sides' },
  { name: 'fixer', label: 'Agent Fixer (Tirion)', job: 'Tirion is writing a fix' },
  { name: 'verifier', label: 'Agent Verifier', job: 'waiting for the SonarQube gate' },
  { name: 'clerk', label: 'Agent Recorder', job: 'filing the verdict for a human' },
  { name: 'reporter', label: 'Agent Reporter', job: 'writing the morning report' },
];

const AGENT_STATUS_LABELS: Readonly<Record<AgentActivity['status'], string>> = {
  working: '● working',
  done: '✓ done',
  failed: '✗ stuck',
  waiting: '· waiting',
};

/** An agent's own summary without the court's prefixes, e.g. `prosecution: `. */
function agentWords(text: string): string {
  return text
    .replace(/^(prosecution|defense)( concedes)?:\s*/i, (_m, _side, concedes) =>
      concedes ? 'concedes: ' : '',
    )
    .replace(/^watch:\s*/, 'watch check: ')
    .replace(/^court reporter \(stub\):\s*/, 'summary: ');
}

/** What the agent is doing now, or what it last did. */
export function agentDoing(state: ViewState, name: AgentName): string {
  const activity = state.agents[name];
  const role = AGENT_ROSTER.find((agent) => agent.name === name);
  if (!activity) return name === 'fixer' ? 'called only for EXPLOITABLE verdicts' : '-';
  if (activity.status === 'working') return `${role?.job ?? 'working'}...`;
  if (activity.status === 'failed') return plainFailure(activity.text);
  if (activity.status === 'waiting') return 'waiting for its turn';
  return agentWords(activity.text) || 'done';
}

function agentModel(state: ViewState, name: AgentName): string {
  if (name === 'fixer') return 'Tirion (Claude)';
  const activity = state.agents[name];
  if (activity?.model) return activity.model;
  return activity || name === 'bailiff' || name === 'verifier' ? 'no AI (code)' : '-';
}

/** The screen's colours: one meaning each, readable on a dark terminal. */
export const PALETTE = {
  gold: '#f5c542',
  red: '#ff5f5f',
  green: '#5fd787',
  yellow: '#ffd75f',
  blue: '#5fafff',
  cyan: '#5fd7d7',
  magenta: '#d787ff',
  orange: '#ff8700',
  pink: '#ff5f87',
  grey: '#8a8a8a',
  white: '#e4e4e4',
  rowBg: '#262a33',
} as const;

const SEVERITY_COLORS: Readonly<Record<string, string>> = {
  BLOCKER: PALETTE.pink,
  HIGH: PALETTE.orange,
  MEDIUM: PALETTE.yellow,
  LOW: PALETTE.blue,
  INFO: PALETTE.grey,
};

export function severityColor(severity: string | undefined): string {
  return SEVERITY_COLORS[severity ?? ''] ?? PALETTE.grey;
}

/** Green for good outcomes, red for danger, yellow for doubt, blue while the court works. */
export function outcomeColor(entry: DocketEntry): string {
  if (entry.status === 'fixed') return PALETTE.green;
  if (entry.status === 'hung_jury') return PALETTE.red;
  if (isPaused(entry)) return PALETTE.grey;
  if (entry.verdict === 'SAFE') return PALETTE.green;
  if (entry.verdict === 'UNSURE') return PALETTE.yellow;
  if (entry.verdict === 'EXPLOITABLE') return entry.step === 'fix' ? PALETTE.magenta : PALETTE.red;
  return PALETTE.blue;
}

function verdictColor(verdict: string | undefined): string {
  if (verdict === 'SAFE') return PALETTE.green;
  if (verdict === 'EXPLOITABLE') return PALETTE.red;
  return PALETTE.yellow;
}

const AGENT_STATUS_COLORS: Readonly<Record<AgentActivity['status'] | 'idle', string>> = {
  working: PALETTE.blue,
  done: PALETTE.green,
  failed: PALETTE.red,
  waiting: PALETTE.grey,
  idle: PALETTE.grey,
};

/** One coloured piece of a row. `width` fixes its columns; the last cell takes the rest. */
export interface Cell {
  readonly text: string;
  readonly fg?: string;
  readonly bold?: boolean;
  readonly width?: number;
}

/** A docket row as coloured cells, with whether it is the case in court. */
export function docketCells(entry: DocketEntry, wide: boolean): Cell[] {
  const cells: Cell[] = [
    {
      text: severityShort(entry.severity),
      fg: severityColor(entry.severity),
      bold: true,
      width: 6,
    },
    { text: ruleTitle(entry.rule), fg: PALETTE.white, width: wide ? 31 : 23 },
  ];
  if (wide) cells.push({ text: shortFile(entry.file), fg: PALETTE.grey, width: 17 });
  cells.push({ text: outcomeLabel(entry), fg: outcomeColor(entry), bold: true });
  return cells;
}

/** An agent row as coloured cells: name, status, model and what it is doing. */
export function agentCells(state: ViewState, name: AgentName, wide: boolean): Cell[] {
  const role = AGENT_ROSTER.find((agent) => agent.name === name);
  const activity = state.agents[name];
  const status = activity?.status ?? 'idle';
  const statusText = activity ? AGENT_STATUS_LABELS[activity.status] : '· idle';
  const cells: Cell[] = [
    { text: role?.label ?? name, fg: PALETTE.white, bold: true, width: 22 },
    { text: statusText, fg: AGENT_STATUS_COLORS[status], bold: status === 'working', width: 11 },
  ];
  if (wide) {
    const model = agentModel(state, name);
    let fg: string = PALETTE.cyan;
    if (name === 'fixer') fg = PALETTE.magenta;
    else if (model.startsWith('no AI') || model === '-') fg = PALETTE.grey;
    cells.push({ text: model, fg, width: 25 });
  }
  const doing = agentDoing(state, name);
  cells.push({ text: doing, fg: status === 'failed' ? PALETTE.red : PALETTE.white });
  return cells;
}

/** A live-feed line as coloured cells: the time, then the sentence in the colour of its news. */
export function feedCells(state: ViewState, item: FeedItem): Cell[] {
  const line = feedLine(state, item);
  const time = line.slice(0, 5);
  const text = line.slice(7);
  const { event } = item;
  let fg: string = PALETTE.white;
  if (event.type === 'ruling') {
    const entry = state.docket.find((candidate) => candidate.caseId === event.caseId);
    fg = verdictColor(entry?.verdict);
  } else if (event.type === 'fix.pr_opened' || event.type === 'appeal') fg = PALETTE.magenta;
  else if (event.type === 'verify.passed') fg = PALETTE.green;
  else if (['verify.failed', 'hung_jury', 'run.crashed_detected'].includes(event.type)) {
    fg = PALETTE.red;
  } else if (event.type === 'step.completed' && event.agent === 'system') fg = PALETTE.red;
  else if (event.type === 'model.fallback') fg = PALETTE.yellow;
  else if (event.type === 'heartbeat' || event.type === 'step.resumed') fg = PALETTE.cyan;
  else if (event.type === 'run.started' || event.type === 'run.finished') fg = PALETTE.gold;
  return [
    { text: time, fg: PALETTE.grey, width: 7 },
    { text, fg },
  ];
}

const SEVERITY_ORDER = ['BLOCKER', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

/** Most severe first, unknown last; cases of one severity keep the order they arrived in. */
function worstFirst(docket: readonly DocketEntry[]): DocketEntry[] {
  const rank = (entry: DocketEntry): number => {
    const index = SEVERITY_ORDER.indexOf(entry.severity ?? '');
    return index === -1 ? SEVERITY_ORDER.length : index;
  };
  return [...docket].sort((a, b) => rank(a) - rank(b));
}

/**
 * The case `delta` rows from `from` in docket order (worst first), stopping at the ends. With no
 * `from`, starts at the case in court.
 */
export function moveSelection(
  state: ViewState,
  from: string | undefined,
  delta: number,
): string | undefined {
  const ordered = worstFirst(state.docket);
  if (ordered.length === 0) return undefined;
  const start = ordered.findIndex((entry) => entry.caseId === (from ?? state.currentCaseId));
  const at = start === -1 ? (delta > 0 ? -1 : ordered.length) : start;
  const next = Math.min(ordered.length - 1, Math.max(0, at + delta));
  return ordered[next]?.caseId;
}

/** Where the case panel's title says the viewer is: live, or a picked case. */
export function casePanelTitle(state: ViewState, picked: boolean): string {
  if (!picked) {
    return state.docket.length > 1 ? 'Now in court  (↑↓ see other cases)' : 'Now in court';
  }
  const ordered = worstFirst(state.docket);
  const at = ordered.findIndex((entry) => entry.caseId === state.currentCaseId) + 1;
  return `Case ${at} of ${ordered.length}  (↑↓ browse · f follow live)`;
}

/** The docket rows that fit, keeping the case in court in view. */
export function docketWindow(state: ViewState, capacity: number): DocketEntry[] {
  const ordered = worstFirst(state.docket);
  if (ordered.length <= capacity) return ordered;
  const at = Math.max(
    0,
    ordered.findIndex((entry) => entry.caseId === state.currentCaseId),
  );
  const start = Math.min(Math.max(0, at - Math.floor(capacity / 2)), ordered.length - capacity);
  return ordered.slice(start, start + capacity);
}

const TILES: readonly { key: keyof Tally; label: string; caption: string; fg: string }[] = [
  { key: 'heard', label: 'JUDGED', caption: 'cases', fg: PALETTE.gold },
  { key: 'fixed', label: 'FIXED', caption: 'PRs merged', fg: PALETTE.green },
  { key: 'safe', label: 'SAFE', caption: 'need your OK', fg: PALETTE.green },
  { key: 'unsure', label: 'UNSURE', caption: 'need you', fg: PALETTE.yellow },
  { key: 'paused', label: 'PAUSED', caption: 'will retry', fg: PALETTE.grey },
  { key: 'hung', label: 'HUNG JURY', caption: 'to a human', fg: PALETTE.red },
];

function tileValue(counts: Tally, key: keyof Tally): string {
  return key === 'heard' ? `${counts.heard}/${counts.total}` : String(counts[key]);
}

/** The court's own end-of-run line, said the way the tiles count. */
function adjournedText(counts: Tally): string {
  const paused = counts.paused > 0 ? `, ${counts.paused} paused` : '';
  return `Court adjourned: ${counts.heard} of ${counts.total} judged${paused}`;
}

/**
 * `text` cut at a word with an ellipsis so it fits `lines` lines of a panel `width` wide. Word wrap
 * leaves up to a word's length free on each line, so a long text gets that much less.
 */
export function clip(text: string, width: number, lines: number): string {
  const perLine = lines === 1 ? width - 1 : width - 12;
  const budget = Math.max(20, perLine * lines);
  if (text.length <= budget) return text;
  const cut = text.slice(0, budget - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > budget / 2 ? cut.slice(0, space) : cut}…`;
}

/** `text` cut to `width` columns with `…`, keeping one space before the next cell; 0 means no limit. */
export function fit(text: string, width: number): string {
  if (width <= 0) return text;
  const room = width - 1;
  if (text.length <= room) return text;
  return room <= 1 ? text.slice(0, room) : `${text.slice(0, room - 1)}…`;
}

/** Lines `text` takes when wrapped at `width`, roughly: words do not split. */
export function lineCount(text: string, width: number): number {
  return Math.max(1, Math.ceil((text.length * 1.12) / Math.max(10, width)));
}

/** Shares `room` lines among texts that each want `need` lines, earlier texts first. */
export function shareLines(need: readonly number[], room: number): number[] {
  const lines = need.map(() => 0);
  let left = Math.max(0, room);
  let grew = true;
  while (left > 0 && grew) {
    grew = false;
    for (let index = 0; index < need.length && left > 0; index += 1) {
      if ((lines[index] ?? 0) < (need[index] ?? 0)) {
        lines[index] = (lines[index] ?? 0) + 1;
        left -= 1;
        grew = true;
      }
    }
  }
  return lines;
}

type Elements = Spec['elements'];

/** Builds the element map: small helpers so each panel reads like its layout. */
class Screen {
  readonly elements: Elements = {};
  private next = 0;

  text(id: string, content: string, props: Record<string, unknown> = {}): string {
    this.elements[id] = { type: 'Text', props: { content, ...props }, children: [] };
    return id;
  }

  stack(id: string, props: Record<string, unknown>, children: string[]): string {
    this.elements[id] = { type: 'Stack', props, children };
    return id;
  }

  /**
   * One line of coloured cells; `bg` shades the whole line. Text longer than its cell ends in `…`;
   * the last cell gets what `room` leaves after the fixed widths.
   */
  row(id: string, cells: readonly Cell[], bg?: string, room?: number): string {
    const fixed = cells.reduce((sum, cell) => sum + (cell.width ?? 0), 0);
    const children = cells.map((cell, index) =>
      this.text(`${id}-${index}`, fit(cell.text, cell.width ?? (room ?? 0) - fixed), {
        wrap: false,
        size: cell.width ?? -1,
        ...(cell.fg ? { fg: cell.fg } : {}),
        ...(cell.bold ? { bold: true } : {}),
        ...(bg ? { bg } : {}),
      }),
    );
    return this.stack(id, { direction: 'horizontal', size: 1, ...(bg ? { bg } : {}) }, children);
  }

  /** A unique id for elements built in a loop. */
  id(prefix: string): string {
    this.next += 1;
    return `${prefix}-${this.next}`;
  }
}

function header(screen: Screen, state: ViewState, context: ViewContext): string[] {
  const where = context.repo ? ` in ${context.repo}` : '';
  const status = statusLine(state);
  const statusFg: Record<string, string> = {
    success: PALETTE.green,
    primary: PALETTE.cyan,
    destructive: PALETTE.red,
    muted: PALETTE.grey,
  };
  return [
    screen.row('header', [
      { text: '▌NIGHT COURT', fg: PALETTE.gold, bold: true, width: 13 },
      { text: `  AI agents judge SonarQube security issues${where}`, fg: PALETTE.white },
    ]),
    screen.text('clock', clockText(state, context), { fg: PALETTE.grey, wrap: false }),
    screen.text('status', status.content, {
      fg: statusFg[status.tone] ?? PALETTE.white,
      bold: true,
      wrap: false,
    }),
  ];
}

function tiles(screen: Screen, counts: Tally): string {
  const children = TILES.map((tile) => {
    const value = tileValue(counts, tile.key);
    const zero = value === '0';
    const content = screen.row(`tile-${tile.key}-text`, [
      { text: value, fg: zero ? PALETTE.grey : tile.fg, bold: true, width: value.length + 2 },
      { text: tile.caption, fg: PALETTE.grey },
    ]);
    return screen.stack(`tile-${tile.key}`, { border: 'rounded', title: tile.label, size: -1 }, [
      content,
    ]);
  });
  return screen.stack('tiles', { direction: 'horizontal', size: 3 }, children);
}

function docketPanel(
  screen: Screen,
  state: ViewState,
  wide: boolean,
  capacity: number,
  room: number,
): string {
  const head: Cell[] = [
    { text: 'Sev', fg: PALETTE.grey, bold: true, width: 6 },
    { text: 'Issue', fg: PALETTE.grey, bold: true, width: wide ? 31 : 23 },
  ];
  if (wide) head.push({ text: 'File', fg: PALETTE.grey, bold: true, width: 17 });
  head.push({ text: 'Outcome', fg: PALETTE.grey, bold: true });
  const rows = docketWindow(state, capacity).map((entry, index) =>
    screen.row(
      `docket-row-${index}`,
      docketCells(entry, wide),
      entry.caseId === state.currentCaseId ? PALETTE.rowBg : undefined,
      room,
    ),
  );
  const empty =
    rows.length === 0 ? [screen.text('docket-empty', 'No cases yet.', { fg: PALETTE.grey })] : [];
  return screen.stack(
    'docketBox',
    { border: 'rounded', title: 'Docket (worst first)', size: wide ? 72 : 50 },
    [screen.row('docket-head', head), ...rows, ...empty],
  );
}

const STEP_COLORS = {
  done: PALETTE.green,
  now: PALETTE.blue,
  paused: PALETTE.red,
  todo: PALETTE.grey,
  note: PALETTE.grey,
} as const;

/** The case's steps on one line: done in green, the one now in blue, those to come in grey. */
export function stepCells(entry: DocketEntry): Cell[] {
  const cells: Cell[] = [];
  stepperParts(entry).forEach((part, index) => {
    if (index > 0) cells.push({ text: '→', fg: PALETTE.grey, width: 2 });
    cells.push({
      text: part.text,
      fg: STEP_COLORS[part.state],
      bold: part.state === 'now' || part.state === 'paused',
      width: part.text.length + 1,
    });
  });
  return cells;
}

/** One part of the case panel: a coloured label line and the words that fit under it. */
interface Said {
  readonly key: string;
  readonly label: Cell[];
  readonly words?: string;
}

/** What was said about the case, verdict first, so the outcome is what the eye meets. */
function caseSayings(entry: DocketEntry): Said[] {
  const sayings: Said[] = [];
  if (entry.verdict) {
    sayings.push({
      key: 'judge',
      label: [
        { text: '▍JUDGE ▸', fg: PALETTE.gold, bold: true, width: 9 },
        {
          text: entry.verdict,
          fg: verdictColor(entry.verdict),
          bold: true,
          width: entry.verdict.length + 1,
        },
        { text: confidenceText(entry.confidence).trim(), fg: PALETTE.grey },
      ],
      ...(entry.reasoning ? { words: entry.reasoning } : {}),
    });
  }
  if (entry.prosecution) {
    const label = entry.conceded
      ? '▍PROSECUTION CONCEDES'
      : '▍PROSECUTION (says it can be exploited)';
    sayings.push({
      key: 'pros',
      label: [{ text: label, fg: PALETTE.red, bold: true }],
      words: entry.prosecution,
    });
  }
  if (entry.defense) {
    sayings.push({
      key: 'def',
      label: [{ text: '▍DEFENSE (says it is safe)', fg: PALETTE.blue, bold: true }],
      words: entry.defense,
    });
  }
  if (entry.prNumber !== undefined) {
    const appeals = entry.appeals > 0 ? `, ${entry.appeals} appeal(s)` : '';
    sayings.push({
      key: 'fix',
      label: [
        { text: `▍TIRION FIX ▸ PR #${entry.prNumber}${appeals}`, fg: PALETTE.magenta, bold: true },
      ],
    });
  }
  if (isPaused(entry)) {
    const why = entry.failure ? plainFailure(entry.failure) : 'stopped without a verdict';
    sayings.unshift({
      key: 'paused',
      label: [{ text: `▍PAUSED ▸ ${why}`, fg: PALETTE.red, bold: true }],
    });
  }
  if (!entry.prosecution && !entry.verdict && !isPaused(entry)) {
    sayings.push({
      key: 'working',
      label: [{ text: '▍The investigator is gathering evidence...', fg: PALETTE.blue, bold: true }],
    });
  }
  return sayings;
}

/** `text` wrapped at word breaks into lines of at most `width` columns; longer words are split. */
export function wrapLines(text: string, width: number): string[] {
  const room = Math.max(1, width);
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length <= room) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    for (; word.length > room; word = word.slice(room)) lines.push(word.slice(0, room));
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

/** One line of the scrolled case text. */
type ScrollLine =
  | { readonly kind: 'blank' }
  | { readonly kind: 'label'; readonly said: Said }
  | { readonly kind: 'words' | 'next'; readonly text: string };

/** How the case panel shares `width` x `height`, both fitted and scrolled. */
function caseLayout(entry: DocketEntry, width: number, height: number) {
  const steps = stepperText(entry);
  const stepLines = lineCount(steps, width);
  const sayings = caseSayings(entry);
  const next = nextText(entry);
  const nextLines = next ? lineCount(`→ ${next}`, width) : 0;
  // Inside the border: title, file line, steps, a label per saying, the next step; the rest is words.
  const fixedLines = 2 + 2 + stepLines + sayings.length + nextLines;
  const gap = height - fixedLines >= 2;
  const room = height - fixedLines - (gap ? 1 : 0);
  const need = sayings.map((saying) => (saying.words ? lineCount(saying.words, width) : 0));
  const lines = shareLines(need, room);
  const cut = sayings.some((saying, index) => {
    const count = lines[index] ?? 0;
    return saying.words && (count === 0 || clip(saying.words, width, count) !== saying.words);
  });
  // On short screens the scrolled text takes the room of the steps and the next step moves into it.
  const pinned = room + sayings.length >= 4;
  const window = Math.max(0, pinned ? room + sayings.length + (gap ? 1 : 0) : height - 4);
  // Line 0 is the gap above the text, so an offset of 1 shows the text from its first line.
  const list: ScrollLine[] = sayings.flatMap((said): ScrollLine[] => [
    { kind: 'blank' },
    { kind: 'label', said },
    ...wrapLines(said.words ?? '', width).map((text) => ({ kind: 'words' as const, text })),
  ]);
  if (!pinned && next) {
    list.push({ kind: 'blank' });
    list.push(...wrapLines(`→ ${next}`, width).map((text) => ({ kind: 'next' as const, text })));
  }
  const overflows = window > 0 && (cut || list.length - 1 > window);
  const max = overflows ? Math.max(1, list.length - window) : 0;
  return {
    steps,
    stepLines,
    sayings,
    next,
    nextLines,
    gap,
    room,
    need,
    lines,
    pinned,
    window,
    list,
    max,
  };
}

type CaseLayout = ReturnType<typeof caseLayout>;

/** The sayings fitted to the panel, each cut to its share of the lines. */
function fittedText(screen: Screen, layout: CaseLayout, width: number): string[] {
  const { sayings, lines, room, gap } = layout;
  const children: string[] = [];
  const spare = room - lines.reduce((sum, count) => sum + count, 0);
  const gaps = spare >= sayings.length;
  if (gap) children.push(screen.text('case-gap', ' ', { wrap: false, size: 1 }));
  sayings.forEach((saying, index) => {
    children.push(screen.row(`case-${saying.key}-label`, saying.label, undefined, width));
    const count = lines[index] ?? 0;
    if (saying.words && count > 0) {
      children.push(
        screen.text(`case-${saying.key}`, clip(saying.words, width, count), {
          fg: PALETTE.white,
          wrap: true,
          size: count,
        }),
      );
    }
    if (gaps) children.push(screen.text(`case-${saying.key}-gap`, ' ', { wrap: false, size: 1 }));
  });
  return children;
}

/** The window of the unclipped text that starts `offset` lines down, never past the end. */
function scrolledText(screen: Screen, layout: CaseLayout, width: number, offset: number): string[] {
  const start = Math.min(offset, layout.max);
  return layout.list.slice(start, start + layout.window).map((line, index) => {
    if (line.kind === 'label') {
      return screen.row(`case-${line.said.key}-label`, line.said.label, undefined, width);
    }
    if (line.kind === 'blank') {
      return screen.text(`case-line-${index}`, ' ', { wrap: false, size: 1 });
    }
    return screen.text(`case-line-${index}`, line.text, {
      fg: line.kind === 'next' ? PALETTE.gold : PALETTE.white,
      wrap: false,
      size: 1,
    });
  });
}

const SCROLL_HINT = 'PgUp/PgDn scroll';

/** The longest form of the title, with the scroll hint, that the panel's border has room for. */
function scrollTitle(title: string, width: number): string {
  const short = title.replace(/\s+\(.*\)$/, '');
  const forms = [`${title}  ·  ${SCROLL_HINT}`, `${short} · ${SCROLL_HINT}`];
  return forms.find((form) => form.length <= width - 2) ?? SCROLL_HINT;
}

/** The case in court (or the one picked), fitted to `width` x `height` inside its border. */
function casePanel(
  screen: Screen,
  state: ViewState,
  width: number,
  height: number,
  title = 'Now in court',
  scroll = 0,
): string {
  const entry = state.docket.find((candidate) => candidate.caseId === state.currentCaseId);
  if (!entry) {
    return screen.stack('caseBox', { border: 'rounded', title, size: -1 }, [
      screen.text('case-wait', 'Waiting for the first case...', { fg: PALETTE.grey }),
    ]);
  }
  const issue = ruleTitle(entry.rule);
  const layout = caseLayout(entry, width, height);
  const { steps, stepLines, next, nextLines, pinned } = layout;
  const scrolled = scroll > 0 && layout.max > 0;
  const children = [
    screen.row(
      'case-title',
      [
        { text: issue, fg: PALETTE.white, bold: true, width: issue.length + 3 },
        { text: entry.severity ?? '?', fg: severityColor(entry.severity), bold: true },
      ],
      undefined,
      width,
    ),
    screen.text(
      'case-where',
      fit(`${shortFile(entry.file)}  ·  SonarQube rule ${entry.rule}`, width),
      {
        fg: PALETTE.grey,
        wrap: false,
      },
    ),
  ];
  if (!scrolled || pinned) {
    children.push(
      steps.length < width
        ? screen.row('case-steps', stepCells(entry))
        : screen.text('case-steps', steps, { fg: PALETTE.cyan, wrap: true, size: stepLines }),
    );
  }
  children.push(
    ...(scrolled ? scrolledText(screen, layout, width, scroll) : fittedText(screen, layout, width)),
  );
  if (next && (!scrolled || pinned)) {
    children.push(
      screen.text('case-next', `→ ${next}`, {
        fg: PALETTE.gold,
        italic: true,
        wrap: true,
        size: nextLines,
      }),
    );
  }
  return screen.stack(
    'caseBox',
    { border: 'rounded', title: layout.max > 0 ? scrollTitle(title, width) : title, size: -1 },
    children,
  );
}

function agentsPanel(screen: Screen, state: ViewState, wide: boolean, room: number): string {
  const head: Cell[] = [
    { text: 'Agent', fg: PALETTE.grey, bold: true, width: 22 },
    { text: 'Status', fg: PALETTE.grey, bold: true, width: 11 },
  ];
  if (wide) head.push({ text: 'AI model', fg: PALETTE.grey, bold: true, width: 25 });
  head.push({ text: 'Doing now', fg: PALETTE.grey, bold: true });
  const rows = AGENT_ROSTER.map(({ name }) => {
    const working = state.agents[name]?.status === 'working';
    return screen.row(
      `agent-${name}`,
      agentCells(state, name, wide),
      working ? PALETTE.rowBg : undefined,
      room,
    );
  });
  return screen.stack(
    'agentsBox',
    { border: 'rounded', title: 'Agents at work', size: AGENT_ROSTER.length + 3 },
    [screen.row('agents-head', head), ...rows],
  );
}

function feedPanel(screen: Screen, state: ViewState, room: number): string {
  const items = state.feed.slice(-3);
  const rows =
    items.length === 0
      ? [screen.text('feed-empty', 'Nothing yet.', { fg: PALETTE.grey })]
      : items.map((item, index) =>
          screen.row(`feed-${index}`, feedCells(state, item), undefined, room),
        );
  return screen.stack(
    'feedBox',
    { border: 'rounded', title: 'Live feed (India time)', size: 5 },
    rows,
  );
}

/** Rows left for the docket and case panels once the header, tiles, agents, feed and footer are drawn. */
function bodyRows(rows: number, tall: boolean): number {
  const fixed = 3 + 3 + 5 + 2 + (tall ? AGENT_ROSTER.length + 3 : 0);
  return Math.max(6, rows - fixed);
}

/** Panel widths and the body's height for a screen size. */
function geometry(context: ViewContext) {
  const columns = context.columns ?? 80;
  const rows = context.rows ?? 24;
  const wide = columns >= WIDE_COLUMNS;
  const tall = rows >= TALL_ROWS;
  const docketWidth = wide ? 72 : 50;
  const caseWidth = Math.max(30, columns - docketWidth - 2);
  return { columns, wide, tall, docketWidth, caseWidth, height: bodyRows(rows, tall) };
}

/** A case picked with the arrow keys takes the docket highlight and the case panel. */
function shownState(state: ViewState, context: ViewContext) {
  const picked = state.docket.some((entry) => entry.caseId === context.selectedCaseId);
  const shown = picked ? { ...state, currentCaseId: context.selectedCaseId } : state;
  return { picked, shown };
}

/** How far the shown case's text scrolls (`max` 0: it all fits) and how far one page moves. */
export function caseScrollLimits(
  state: ViewState,
  context: ViewContext = {},
): { max: number; page: number } {
  const { shown } = shownState(state, context);
  const entry = shown.docket.find((candidate) => candidate.caseId === shown.currentCaseId);
  if (!entry) return { max: 0, page: 1 };
  const { caseWidth, height } = geometry(context);
  const { max, window } = caseLayout(entry, caseWidth, height);
  return { max, page: Math.max(1, window - 1) };
}

/** The whole screen as a json-render spec built only from the view state and its context. */
export function buildSpec(state: ViewState, context: ViewContext = {}): Spec {
  const counts = tally(state);
  const { columns, wide, tall, docketWidth, caseWidth, height } = geometry(context);
  const screen = new Screen();
  const { picked, shown } = shownState(state, context);
  const body = screen.stack('body', { direction: 'horizontal', size: -1 }, [
    docketPanel(screen, shown, wide, height - 3, docketWidth - 2),
    casePanel(screen, shown, caseWidth, height, casePanelTitle(shown, picked), context.caseScroll),
  ]);
  const progress = screen.elements;
  progress.progress = {
    type: 'Meter',
    props: {
      value: counts.total === 0 ? 0 : closedCount(state) / counts.total,
      label: `Progress: ${closedCount(state)} of ${counts.total} cases done`,
      tone: 'success',
      size: 34,
    },
    children: [],
  };
  const help = screen.text(
    'help',
    'q quit · ↑↓ browse cases · f follow live · PgUp/PgDn scroll case · SAFE/UNSURE need OK',
    { fg: PALETTE.grey, size: -1 },
  );
  const footer = screen.stack('footer', { direction: 'horizontal', gap: 2, size: 2 }, [
    'progress',
    help,
  ]);
  screen.stack('root', { direction: 'vertical' }, [
    ...header(screen, state, context),
    tiles(screen, counts),
    body,
    ...(tall ? [agentsPanel(screen, state, wide, columns - 2)] : []),
    feedPanel(screen, state, columns - 2),
    footer,
  ]);
  return { root: 'root', elements: screen.elements };
}
