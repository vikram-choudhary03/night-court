import type { Spec } from '@json-render/tui';
import type { AgentName } from '../contracts/index.js';
import { FINAL_STATUSES, type DocketEntry, type ViewState } from './state.js';

const AGENT_LABELS: Readonly<Record<AgentName, string>> = {
  bailiff: 'Bailiff',
  investigator: 'Investigator',
  prosecutor: 'Prosecutor',
  defender: 'Defender',
  judge: 'Judge',
  fixer: 'Fixer',
  verifier: 'Verifier',
  clerk: 'Clerk',
  reporter: 'Reporter',
  system: 'System',
};

const BANNER_TONES = { info: 'primary', warn: 'destructive', done: 'success' } as const;

/** Points the cases-per-hour sparkline samples across the run. */
export const SPARKLINE_POINTS = 40;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** `h:mm:ss` for a duration in ms; negative or missing durations read as zero. */
export function formatDuration(ms: number | undefined): string {
  const total = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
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

function caseNumber(state: ViewState): number {
  const index = state.docket.findIndex((entry) => entry.caseId === state.currentCaseId);
  return index + 1;
}

function headerText(state: ViewState): string {
  const cost = `${formatTokens(state.inputTokens + state.outputTokens)} tok`;
  const usd = state.usd === undefined ? '' : ` $${state.usd.toFixed(2)}`;
  const parts = [
    'NIGHT COURT',
    `run ${formatDuration(runTimeMs(state))}`,
    `case ${caseNumber(state)}/${totalCount(state)}`,
    `cost ${cost}${usd}`,
  ];
  return parts.join('  |  ');
}

function docketRows(state: ViewState): { value: string; cells: string[] }[] {
  return state.docket.map((entry: DocketEntry) => ({
    value: entry.caseId,
    cells: [entry.caseId, entry.rule, entry.status, entry.verdict ?? '-'],
  }));
}

/** Markdown for the current case: who said what, newest last. */
export function caseMarkdown(state: ViewState): string {
  const entry = state.docket.find((candidate) => candidate.caseId === state.currentCaseId);
  if (!entry) return '_Waiting for the first case..._';
  const facts = [`**${entry.rule}**`, `step ${entry.step ?? '-'}`];
  if (entry.verdict) {
    const confidence =
      entry.confidence === undefined ? '' : ` (${Math.round(entry.confidence * 100)}%)`;
    facts.push(`${entry.verdict}${confidence}`);
  }
  if (entry.prNumber !== undefined) facts.push(`PR #${entry.prNumber}`);
  if (entry.appeals > 0) facts.push(`appeals ${entry.appeals}`);
  const lines = entry.transcript.map((line) => `- **${AGENT_LABELS[line.agent]}:** ${line.text}`);
  if (lines.length === 0) lines.push('_No arguments yet._');
  return `${facts.join(' - ')}\n\n${lines.join('\n')}`;
}

function statusLine(state: ViewState): { content: string; tone: string } {
  if (state.banner) return { content: state.banner.text, tone: BANNER_TONES[state.banner.tone] };
  if (state.eventCount === 0) return { content: 'Waiting for court events...', tone: 'muted' };
  return { content: `In session - ${state.eventCount} events`, tone: 'muted' };
}

/** The whole screen as a json-render spec built only from the view state. */
export function buildSpec(state: ViewState): Spec {
  const total = totalCount(state);
  const closed = closedCount(state);
  const rates = casesPerHour(state);
  const latestRate = rates.at(-1) ?? 0;
  const status = statusLine(state);
  return {
    root: 'root',
    elements: {
      root: {
        type: 'Stack',
        props: { direction: 'vertical' },
        children: ['header', 'status', 'body', 'footer'],
      },
      header: {
        type: 'Text',
        props: { content: headerText(state), tone: 'heading', bold: true, wrap: false },
        children: [],
      },
      status: {
        type: 'Text',
        props: { content: status.content, tone: status.tone, wrap: false },
        children: [],
      },
      body: {
        type: 'Stack',
        props: { direction: 'horizontal', size: -1 },
        children: ['docketBox', 'caseBox'],
      },
      docketBox: {
        type: 'Stack',
        props: { border: 'rounded', title: 'Docket', size: 45 },
        children: ['docket'],
      },
      docket: {
        type: 'Table',
        props: {
          columns: [
            { label: 'Case', width: 6 },
            { label: 'Rule', width: 12 },
            { label: 'Status', width: 11 },
            { label: 'Verdict', width: 11 },
          ],
          rows: docketRows(state),
          ...(state.currentCaseId ? { value: state.currentCaseId } : {}),
          size: -1,
        },
        children: [],
      },
      caseBox: {
        type: 'Stack',
        props: { border: 'rounded', title: state.currentCaseId ?? 'Current case', size: -1 },
        children: ['case'],
      },
      // Markdown rendered in a scroll area that sticks to the end, so the newest argument shows.
      case: {
        type: 'ScrollArea',
        props: { content: caseMarkdown(state), mode: 'markdown', stickToEnd: true, size: -1 },
        children: [],
      },
      footer: {
        type: 'Stack',
        props: { direction: 'horizontal', gap: 2, size: 4 },
        children: ['progress', 'rate'],
      },
      progress: {
        type: 'Meter',
        props: {
          value: total === 0 ? 0 : closed / total,
          label: `Progress ${closed}/${total} cases`,
          tone: 'success',
        },
        children: [],
      },
      rate: {
        type: 'Sparkline',
        props: {
          values: rates.length > 0 ? rates : [0],
          label: `Cases/hour ${latestRate}`,
          min: 0,
          tone: 'primary',
        },
        children: [],
      },
    },
  };
}
