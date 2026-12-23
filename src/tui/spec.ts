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

function titleText(context: ViewContext): string {
  const where = context.repo ? ` in ${context.repo}` : '';
  return `NIGHT COURT  ·  AI agents judge SonarQube security issues${where}`;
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
  { step: 'intake', label: 'Bailiff' },
  { step: 'investigate', label: 'Investigator' },
  { step: 'argue', label: 'Arguments' },
  { step: 'judge', label: 'Judge' },
  { step: 'fix', label: 'Tirion fix' },
  { step: 'verify', label: 'SonarQube gate' },
];

/** `Bailiff ✓ → Investigator ✓ → … → Judge … → Tirion fix ·`: where the case is in the court. */
export function stepperText(entry: DocketEntry): string {
  const at = STEPPER.findIndex((s) => s.step === entry.step);
  const noFix = entry.verdict !== undefined && entry.verdict !== 'EXPLOITABLE';
  const done = FINAL_STATUSES.has(entry.status) && !isPaused(entry);
  const parts = STEPPER.filter(({ step }) => !(noFix && (step === 'fix' || step === 'verify'))).map(
    ({ label }) => {
      const index = STEPPER.findIndex((s) => s.label === label);
      if (isPaused(entry) && index === at) return `${label} ✗ paused`;
      if (done || index < at) return `${label} ✓`;
      if (index === at) return `${label} …`;
      return `${label} ·`;
    },
  );
  if (noFix) parts.push('no fix needed');
  return parts.join(' → ');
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
        return `Bailiff opened ${title} in ${shortFile(entry?.file)}`;
      }
      case 'ruling': {
        const entry = state.docket.find((candidate) => candidate.caseId === event.caseId);
        const verdict = entry?.verdict ?? event.summary.split(' ')[0] ?? '';
        return `Judge ruled ${verdict} on ${title}`;
      }
      case 'fix.pr_opened':
        return `Tirion opened a fix PR for ${title}`;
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
      case 'heartbeat':
        return event.caseId === undefined
          ? `Watch check: ${event.summary.replace(/^watch:\s*/, '')}`
          : `Re-checked the merged fix for ${title}`;
      case 'step.completed':
        if (event.agent === 'investigator') return `Investigator: ${event.summary}`;
        if (event.agent === 'prosecutor') {
          return /concedes/i.test(event.summary)
            ? `Prosecution conceded ${title}`
            : `Prosecution argued ${title}`;
        }
        if (event.agent === 'defender') return `Defense argued ${title}`;
        return `Paused ${title}: ${plainFailure(event.summary)}`;
      default:
        return event.summary;
    }
  })();
  return `${formatIst(item.at)}  ${text}`;
}

/** The court's agents in the order a case meets them, with their job in plain words. */
export const AGENT_ROSTER: readonly { name: AgentName; label: string; job: string }[] = [
  { name: 'bailiff', label: 'Bailiff', job: 'fetching issues from SonarQube' },
  { name: 'investigator', label: 'Investigator', job: 'reading the code and its callers' },
  { name: 'prosecutor', label: 'Prosecutor', job: 'arguing it can be exploited' },
  { name: 'defender', label: 'Defender', job: 'arguing it is safe' },
  { name: 'judge', label: 'Judge', job: 'weighing both sides' },
  { name: 'fixer', label: 'Fixer (Tirion)', job: 'Tirion is writing a fix' },
  { name: 'verifier', label: 'Verifier', job: 'waiting for the SonarQube gate' },
  { name: 'clerk', label: 'Clerk', job: 'filing the verdict' },
  { name: 'reporter', label: 'Court Reporter', job: 'writing the morning report' },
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

function agentColumns(columns: number, wide: boolean) {
  const doing = Math.max(20, columns - (wide ? 58 : 32));
  const list = [
    { label: 'Agent', width: 15 },
    { label: 'Status', width: 10 },
  ];
  if (wide) list.push({ label: 'Model', width: 24 });
  list.push({ label: 'Doing now', width: doing });
  return list;
}

function agentRows(state: ViewState, wide: boolean): { value: string; cells: string[] }[] {
  return AGENT_ROSTER.map(({ name, label }) => {
    const activity = state.agents[name];
    const status = activity ? AGENT_STATUS_LABELS[activity.status] : '· idle';
    const cells = [label, status];
    if (wide) cells.push(agentModel(state, name));
    cells.push(agentDoing(state, name));
    return { value: name, cells };
  });
}

function docketColumns(wide: boolean) {
  const columns = [
    { label: 'Sev', width: 5 },
    { label: 'Issue', width: wide ? 27 : 22 },
  ];
  if (wide) columns.push({ label: 'File', width: 15 });
  columns.push({ label: 'Outcome', width: 15 });
  return columns;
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

function docketRows(state: ViewState, wide: boolean): { value: string; cells: string[] }[] {
  return worstFirst(state.docket).map((entry: DocketEntry) => {
    const cells = [severityShort(entry.severity), ruleTitle(entry.rule)];
    if (wide) cells.push(shortFile(entry.file));
    cells.push(outcomeLabel(entry));
    return { value: entry.caseId, cells };
  });
}

const TILES: readonly { key: keyof Tally; label: string; caption: string; tone: string }[] = [
  { key: 'heard', label: 'JUDGED', caption: 'cases', tone: 'heading' },
  { key: 'fixed', label: 'FIXED', caption: 'PRs merged', tone: 'success' },
  { key: 'safe', label: 'SAFE', caption: 'need your OK', tone: 'success' },
  { key: 'unsure', label: 'UNSURE', caption: 'need you', tone: 'highlight' },
  { key: 'paused', label: 'PAUSED', caption: 'will retry', tone: 'muted' },
  { key: 'hung', label: 'HUNG JURY', caption: 'to a human', tone: 'destructive' },
];

function tileValue(counts: Tally, key: keyof Tally): string {
  return key === 'heard' ? `${counts.heard}/${counts.total}` : String(counts[key]);
}

/** The court's own end-of-run line, said the way the tiles count. */
function adjournedText(counts: Tally): string {
  const paused = counts.paused > 0 ? `, ${counts.paused} paused` : '';
  return `Court adjourned: ${counts.heard} of ${counts.total} judged${paused}`;
}

/** The whole screen as a json-render spec built only from the view state and its context. */
export function buildSpec(state: ViewState, context: ViewContext = {}): Spec {
  const counts = tally(state);
  const status = statusLine(state);
  const wide = (context.columns ?? 0) >= WIDE_COLUMNS;
  const tall = (context.rows ?? 0) >= TALL_ROWS;
  const feed = state.feed.slice(-3).map((item) => feedLine(state, item));
  const elements: Spec['elements'] = {
    root: {
      type: 'Stack',
      props: { direction: 'vertical' },
      children: [
        'header',
        'clock',
        'status',
        'tiles',
        'body',
        ...(tall ? ['agentsBox'] : []),
        'feedBox',
        'footer',
      ],
    },
    header: {
      type: 'Text',
      props: { content: titleText(context), tone: 'heading', bold: true, wrap: false },
      children: [],
    },
    clock: {
      type: 'Text',
      props: { content: clockText(state, context), tone: 'muted', wrap: false },
      children: [],
    },
    status: {
      type: 'Text',
      props: { content: status.content, tone: status.tone, bold: true, wrap: false },
      children: [],
    },
    tiles: {
      type: 'Stack',
      props: { direction: 'horizontal', size: 3 },
      children: TILES.map((tile) => `tile-${tile.key}`),
    },
    body: {
      type: 'Stack',
      props: { direction: 'horizontal', size: -1 },
      children: ['docketBox', 'caseBox'],
    },
    docketBox: {
      type: 'Stack',
      props: { border: 'rounded', title: 'Docket (worst first)', size: wide ? 68 : 48 },
      children: ['docket'],
    },
    docket: {
      type: 'Table',
      props: {
        columns: docketColumns(wide),
        rows: docketRows(state, wide),
        ...(state.currentCaseId ? { value: state.currentCaseId } : {}),
        size: -1,
      },
      children: [],
    },
    caseBox: {
      type: 'Stack',
      props: { border: 'rounded', title: 'Now in court', size: -1 },
      children: ['caseHeader', 'case'],
    },
    caseHeader: {
      type: 'Text',
      props: { content: caseHeader(state), tone: 'heading', bold: true, size: 5 },
      children: [],
    },
    // Markdown in a scroll area that sticks to the end, so the newest argument shows.
    case: {
      type: 'ScrollArea',
      props: { content: caseMarkdown(state), mode: 'markdown', stickToEnd: true, size: -1 },
      children: [],
    },
    agentsBox: {
      type: 'Stack',
      props: { border: 'rounded', title: 'Agents at work', size: AGENT_ROSTER.length + 3 },
      children: ['agents'],
    },
    agents: {
      type: 'Table',
      props: {
        columns: agentColumns(context.columns ?? 80, wide),
        rows: agentRows(state, wide),
        size: -1,
      },
      children: [],
    },
    feedBox: {
      type: 'Stack',
      props: { border: 'rounded', title: 'Live feed (India time)', size: 5 },
      children: ['feed'],
    },
    feed: {
      type: 'Text',
      props: { content: feed.length > 0 ? feed.join('\n') : 'Nothing yet.', wrap: false },
      children: [],
    },
    footer: {
      type: 'Stack',
      props: { direction: 'horizontal', gap: 2, size: 2 },
      children: ['progress', 'help'],
    },
    progress: {
      type: 'Meter',
      props: {
        value: counts.total === 0 ? 0 : closedCount(state) / counts.total,
        label: `Progress: ${closedCount(state)} of ${counts.total} cases done`,
        tone: 'success',
        size: 34,
      },
      children: [],
    },
    help: {
      type: 'Text',
      props: {
        content: 'q: quit  ·  SAFE / UNSURE wait for a human to approve in the morning docket',
        tone: 'muted',
        size: -1,
      },
      children: [],
    },
  };
  for (const tile of TILES) {
    elements[`tile-${tile.key}`] = {
      type: 'Stack',
      props: { border: 'rounded', title: tile.label, size: -1 },
      children: [`tile-${tile.key}-text`],
    };
    elements[`tile-${tile.key}-text`] = {
      type: 'Text',
      props: {
        content: `${tileValue(counts, tile.key)}  ${tile.caption}`,
        tone: tile.tone,
        bold: true,
        wrap: false,
      },
      children: [],
    };
  }
  return { root: 'root', elements };
}
