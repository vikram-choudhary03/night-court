import { z } from 'zod';
import {
  CaseStatusSchema,
  CostDataSchema,
  VerdictSchema,
  type AgentName,
  type CaseStatus,
  type CaseStep,
  type CourtEvent,
  type Verdict,
} from '../contracts/index.js';

/** One line of the current-case transcript. */
export interface TranscriptEntry {
  readonly agent: AgentName;
  readonly text: string;
}

/** One docket row, in the order cases were opened. */
export interface DocketEntry {
  readonly caseId: string;
  readonly rule: string;
  readonly status: CaseStatus;
  readonly verdict?: Verdict;
  readonly confidence?: number;
  readonly step?: CaseStep;
  readonly appeals: number;
  readonly prNumber?: number;
  readonly transcript: readonly TranscriptEntry[];
}

/** A one-line notice under the header: crash, resume, finish or adjournment. */
export interface Banner {
  readonly tone: 'info' | 'warn' | 'done';
  readonly text: string;
}

/** Everything the live view shows, derived only from court events. */
export interface ViewState {
  readonly runId?: string;
  readonly startedAt?: number;
  readonly lastEventAt?: number;
  readonly totalCases?: number;
  readonly docket: readonly DocketEntry[];
  readonly currentCaseId?: string;
  /** Epoch ms of each case reaching a final status, oldest first. */
  readonly closedAt: readonly number[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usd?: number;
  readonly eventCount: number;
  readonly banner?: Banner;
  readonly finished: boolean;
}

export const initialViewState: ViewState = {
  docket: [],
  closedAt: [],
  inputTokens: 0,
  outputTokens: 0,
  eventCount: 0,
  finished: false,
};

/** Statuses after which a case no longer moves on its own. */
export const FINAL_STATUSES: ReadonlySet<CaseStatus> = new Set([
  'fixed',
  'needs_human',
  'hung_jury',
  'closed',
]);

/** Transcript lines kept per case; the panel only has room for the latest few. */
export const TRANSCRIPT_LIMIT = 8;

// Event `data` is free-form in the contract; the view reads these optional fields defensively.
const RunStartedDataSchema = z.object({ totalCases: z.number().int().nonnegative() });
const CaseOpenedDataSchema = z.object({ rule: z.string().min(1) });
const RulingDataSchema = z.object({
  verdict: VerdictSchema,
  confidence: z.number().min(0).max(1).optional(),
});
const PrDataSchema = z.object({ prNumber: z.number().int().positive() });
const StatusDataSchema = z.object({ status: CaseStatusSchema });
const UsdDataSchema = z.object({ usd: z.number().nonnegative() });

function dataOf<T>(schema: z.ZodType<T>, event: CourtEvent): T | undefined {
  const result = schema.safeParse(event.data);
  return result.success ? result.data : undefined;
}

const TRANSCRIPT_AGENTS: ReadonlySet<AgentName> = new Set([
  'prosecutor',
  'defender',
  'judge',
  'fixer',
  'verifier',
]);

function blankEntry(caseId: string): DocketEntry {
  return { caseId, rule: '?', status: 'open', appeals: 0, transcript: [] };
}

function withTranscript(entry: DocketEntry, event: CourtEvent): DocketEntry {
  if (!TRANSCRIPT_AGENTS.has(event.agent) || event.summary.trim() === '') return entry;
  if (event.type === 'step.started' || event.type === 'cost') return entry;
  const transcript = [...entry.transcript, { agent: event.agent, text: event.summary }];
  return { ...entry, transcript: transcript.slice(-TRANSCRIPT_LIMIT) };
}

/** Docket changes one case event causes, before the transcript line is added. */
function applyCaseEvent(entry: DocketEntry, event: CourtEvent): DocketEntry {
  const step = event.step ?? entry.step;
  const base: DocketEntry = step ? { ...entry, step } : entry;
  switch (event.type) {
    case 'case.opened': {
      const rule = dataOf(CaseOpenedDataSchema, event)?.rule ?? base.rule;
      return { ...base, rule };
    }
    case 'ruling': {
      const ruling = dataOf(RulingDataSchema, event);
      if (!ruling) return base;
      const status: CaseStatus = ruling.verdict === 'EXPLOITABLE' ? 'in_progress' : 'needs_human';
      return { ...base, verdict: ruling.verdict, confidence: ruling.confidence, status };
    }
    case 'fix.pr_opened':
      return { ...base, status: 'in_progress', prNumber: dataOf(PrDataSchema, event)?.prNumber };
    case 'verify.passed':
      return { ...base, status: 'fixed' };
    case 'appeal':
      return { ...base, status: 'in_progress', appeals: base.appeals + 1 };
    case 'hung_jury':
      return { ...base, status: 'hung_jury' };
    case 'step.started':
    case 'step.resumed':
    case 'handoff':
    case 'verify.failed':
      return FINAL_STATUSES.has(base.status) ? base : { ...base, status: 'in_progress' };
    default: {
      const status = dataOf(StatusDataSchema, event)?.status;
      return status ? { ...base, status } : base;
    }
  }
}

function updateDocket(state: ViewState, event: CourtEvent, at: number): ViewState {
  const caseId = event.caseId;
  if (!caseId) return state;
  const index = state.docket.findIndex((entry) => entry.caseId === caseId);
  const before = index >= 0 ? state.docket[index] : undefined;
  const after = withTranscript(applyCaseEvent(before ?? blankEntry(caseId), event), event);
  const docket =
    index >= 0
      ? state.docket.map((entry, i) => (i === index ? after : entry))
      : [...state.docket, after];
  const nowFinal = FINAL_STATUSES.has(after.status);
  const wasFinal = before !== undefined && FINAL_STATUSES.has(before.status);
  const closedAt = nowFinal && !wasFinal ? [...state.closedAt, at] : state.closedAt;
  return { ...state, docket, closedAt, currentCaseId: caseId };
}

function stepLabel(step: CaseStep | undefined): string {
  return step ?? 'unknown';
}

function updateRun(state: ViewState, event: CourtEvent, at: number): ViewState {
  switch (event.type) {
    case 'run.started':
      return {
        ...state,
        runId: event.runId,
        startedAt: state.startedAt ?? at,
        totalCases: dataOf(RunStartedDataSchema, event)?.totalCases ?? state.totalCases,
        finished: false,
      };
    case 'cost': {
      const cost = dataOf(CostDataSchema, event);
      const usd = dataOf(UsdDataSchema, event)?.usd;
      return {
        ...state,
        inputTokens: state.inputTokens + (cost?.inputTokens ?? 0),
        outputTokens: state.outputTokens + (cost?.outputTokens ?? 0),
        usd: usd === undefined ? state.usd : (state.usd ?? 0) + usd,
      };
    }
    case 'run.crashed_detected':
      return { ...state, banner: { tone: 'warn', text: `Crash detected: ${event.summary}` } };
    case 'step.resumed': {
      const number = state.docket.findIndex((entry) => entry.caseId === event.caseId) + 1;
      const where = number > 0 ? `case #${number}` : (event.caseId ?? 'unknown case');
      const text = `Resumed at ${where}, step ${stepLabel(event.step)}`;
      return { ...state, banner: { tone: 'info', text } };
    }
    case 'run.finished':
      return { ...state, finished: true, banner: { tone: 'done', text: event.summary } };
    default:
      return state;
  }
}

/**
 * Fold one court event into the view state. Pure: `at` is the event's own timestamp, so replaying
 * a run gives the same screen as watching it live.
 */
export function reduceCourtEvent(state: ViewState, event: CourtEvent): ViewState {
  const at = Date.parse(event.ts);
  const runId = state.runId ?? event.runId;
  const seen: ViewState = {
    ...state,
    runId,
    startedAt: state.startedAt ?? at,
    lastEventAt: Math.max(state.lastEventAt ?? at, at),
    eventCount: state.eventCount + 1,
    // A fresh event means the court is alive again, so an adjournment notice no longer holds.
    banner: state.banner?.tone === 'done' && !state.finished ? undefined : state.banner,
  };
  // Order matters: `step.resumed` numbers its case from the docket, so the docket goes first.
  return updateRun(updateDocket(seen, event, at), event, at);
}

/** Show that the court process is gone after a quiet spell. */
export function markAdjourned(state: ViewState): ViewState {
  if (state.finished) return state;
  return { ...state, banner: { tone: 'done', text: 'Court adjourned (process stopped)' } };
}

/** Whether the adjournment notice is showing. */
export function isAdjourned(state: ViewState): boolean {
  return state.banner?.tone === 'done' && !state.finished;
}
