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
import { ruleTitle } from '../sonar/ruleTitles.js';

/** One line of the current-case transcript. */
export interface TranscriptEntry {
  readonly agent: AgentName;
  readonly text: string;
}

/** One docket row, in the order cases were opened. */
export interface DocketEntry {
  readonly caseId: string;
  readonly rule: string;
  readonly severity?: string;
  readonly file?: string;
  readonly status: CaseStatus;
  readonly verdict?: Verdict;
  readonly confidence?: number;
  /** The judge's one-paragraph reason for the verdict. */
  readonly reasoning?: string;
  /** Latest prosecution argument, or its concession. */
  readonly prosecution?: string;
  readonly conceded?: boolean;
  /** Latest defense argument. */
  readonly defense?: string;
  /** Why the case stopped without a verdict, as the court logged it. */
  readonly failure?: string;
  readonly step?: CaseStep;
  readonly appeals: number;
  readonly prNumber?: number;
  readonly transcript: readonly TranscriptEntry[];
}

/** What one agent is doing: working on the case in court, done with it, stuck, or waiting. */
export type AgentStatus = 'working' | 'done' | 'failed' | 'waiting';

export interface AgentActivity {
  readonly status: AgentStatus;
  /** The agent's own latest words (an event summary); empty while it works. */
  readonly text: string;
  readonly at: number;
  /** The AI model it last used, from its cost events. */
  readonly model?: string;
}

/** One court event worth telling a viewer about, for the live feed. */
export interface FeedItem {
  readonly at: number;
  readonly event: CourtEvent;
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
  /** Newest last; at most {@link FEED_LIMIT} items. */
  readonly feed: readonly FeedItem[];
  /** Keep-watch polls seen, and when the latest one happened. */
  readonly watchPolls: number;
  readonly lastWatchAt?: number;
  /** Each agent's latest activity; agents that never acted are missing. */
  readonly agents: Readonly<Partial<Record<AgentName, AgentActivity>>>;
}

export const initialViewState: ViewState = {
  docket: [],
  closedAt: [],
  inputTokens: 0,
  outputTokens: 0,
  eventCount: 0,
  finished: false,
  feed: [],
  watchPolls: 0,
  agents: {},
};

const ModelDataSchema = z.object({ model: z.string().min(1) });

/** Event types that end an agent's turn, with its own words as the summary. */
const AGENT_DONE_TYPES: ReadonlySet<CourtEvent['type']> = new Set([
  'step.completed',
  'ruling',
  'fix.pr_opened',
  'verify.passed',
  'verify.failed',
  'appeal',
  'hung_jury',
  'heartbeat',
]);

type Agents = ViewState['agents'];

/** A new case: everyone but the bailiff waits for it again, keeping the model they use. */
function agentsForNewCase(agents: Agents, event: CourtEvent, at: number): Agents {
  const next: Partial<Record<AgentName, AgentActivity>> = {};
  for (const [name, activity] of Object.entries(agents) as [AgentName, AgentActivity][]) {
    next[name] = { ...activity, status: 'waiting', text: '' };
  }
  next.bailiff = { ...agents.bailiff, status: 'done', text: event.summary, at };
  return next;
}

/** A parked case: whoever was still working on it is stuck, with the reason. */
function agentsStuck(agents: Agents, reason: string, at: number): Agents {
  const next: Partial<Record<AgentName, AgentActivity>> = { ...agents };
  for (const [name, activity] of Object.entries(agents) as [AgentName, AgentActivity][]) {
    if (activity.status === 'working')
      next[name] = { ...activity, status: 'failed', text: reason, at };
  }
  return next;
}

function updateAgents(state: ViewState, event: CourtEvent, at: number): ViewState {
  const agents = state.agents;
  if (event.type === 'case.opened')
    return { ...state, agents: agentsForNewCase(agents, event, at) };
  if (event.agent === 'system') {
    const error = dataOf(FailureDataSchema, event)?.error;
    return error ? { ...state, agents: agentsStuck(agents, error, at) } : state;
  }
  const before = agents[event.agent];
  if (event.type === 'cost') {
    const model = dataOf(ModelDataSchema, event)?.model;
    if (!model) return state;
    const activity: AgentActivity = before
      ? { ...before, model }
      : { status: 'working', text: '', at, model };
    return { ...state, agents: { ...agents, [event.agent]: activity } };
  }
  let status: AgentStatus | undefined;
  if (event.type === 'step.started' || event.type === 'step.resumed') status = 'working';
  else if (AGENT_DONE_TYPES.has(event.type)) status = 'done';
  if (!status) return state;
  const text = status === 'working' ? '' : event.summary;
  const activity: AgentActivity = { ...before, status, text, at };
  return { ...state, agents: { ...agents, [event.agent]: activity } };
}

/** Live-feed lines kept. */
export const FEED_LIMIT = 6;

/** Event types a viewer cares about; the rest (costs, step starts) stay out of the feed. */
const FEED_TYPES: ReadonlySet<CourtEvent['type']> = new Set([
  'run.started',
  'case.opened',
  'ruling',
  'fix.pr_opened',
  'verify.passed',
  'verify.failed',
  'appeal',
  'hung_jury',
  'run.crashed_detected',
  'step.resumed',
  'run.finished',
  'heartbeat',
  'model.fallback',
]);

function isFeedWorthy(event: CourtEvent): boolean {
  if (FEED_TYPES.has(event.type)) return true;
  if (event.type !== 'step.completed') return false;
  return ['investigator', 'prosecutor', 'defender', 'system'].includes(event.agent);
}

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
const CaseOpenedDataSchema = z.object({
  rule: z.string().min(1),
  file: z.string().optional(),
  severity: z.string().optional(),
});
const RulingDataSchema = z.object({
  verdict: VerdictSchema,
  confidence: z.number().min(0).max(1).optional(),
  reasoning: z.string().optional(),
});
const FailureDataSchema = z.object({ error: z.string() });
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
      const opened = dataOf(CaseOpenedDataSchema, event);
      return {
        ...base,
        rule: opened?.rule ?? base.rule,
        ...(opened?.file ? { file: opened.file } : {}),
        ...(opened?.severity ? { severity: opened.severity } : {}),
      };
    }
    case 'ruling': {
      const ruling = dataOf(RulingDataSchema, event);
      if (!ruling) return base;
      const status: CaseStatus = ruling.verdict === 'EXPLOITABLE' ? 'in_progress' : 'needs_human';
      return {
        ...base,
        verdict: ruling.verdict,
        confidence: ruling.confidence,
        reasoning: ruling.reasoning ?? base.reasoning,
        status,
      };
    }
    case 'step.completed':
      return withArgument(withStatus(base, event), event);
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
    default:
      return withStatus(base, event);
  }
}

/** A status carried in the event data, plus the error that parked the case, if any. */
function withStatus(entry: DocketEntry, event: CourtEvent): DocketEntry {
  const status = dataOf(StatusDataSchema, event)?.status;
  if (!status) return entry;
  const error = dataOf(FailureDataSchema, event)?.error;
  return error ? { ...entry, status, failure: error } : { ...entry, status };
}

/** Strips the `prosecution: ` / `defense: ` prefix the court puts on argument summaries. */
function argumentText(summary: string): string {
  return summary.replace(/^(prosecution|defense)( concedes)?:\s*/i, '');
}

function withArgument(entry: DocketEntry, event: CourtEvent): DocketEntry {
  if (event.agent === 'prosecutor') {
    const conceded = /^prosecution concedes:/i.test(event.summary);
    return { ...entry, prosecution: argumentText(event.summary), conceded };
  }
  if (event.agent === 'defender') return { ...entry, defense: argumentText(event.summary) };
  return entry;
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
      // The court's own summary names the run id, which means nothing to a viewer.
      return {
        ...state,
        banner: { tone: 'warn', text: 'The court stopped unexpectedly: resuming where it was' },
      };
    case 'step.resumed': {
      const found = state.docket.find((entry) => entry.caseId === event.caseId);
      const where = found ? ` "${ruleTitle(found.rule)}"` : '';
      const text = `Resumed${where} where it left off`;
      return { ...state, banner: { tone: 'info', text } };
    }
    case 'run.finished':
      return { ...state, finished: true, banner: { tone: 'done', text: event.summary } };
    case 'heartbeat':
      return event.caseId === undefined
        ? { ...state, watchPolls: state.watchPolls + 1, lastWatchAt: at }
        : state;
    default:
      return state;
  }
}

function updateFeed(state: ViewState, event: CourtEvent, at: number): ViewState {
  if (!isFeedWorthy(event)) return state;
  return { ...state, feed: [...state.feed, { at, event }].slice(-FEED_LIMIT) };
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
  const run = updateRun(updateDocket(seen, event, at), event, at);
  return updateAgents(updateFeed(run, event, at), event, at);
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
