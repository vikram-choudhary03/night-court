import { z } from 'zod';
import {
  CostDataSchema,
  PrecedentPatternSchema,
  VerdictSchema,
  type Argument,
  type Case,
  type CaseFile,
  type CourtEvent,
  type FixAttempt,
  type Precedent,
  type Ruling,
  type Verdict,
} from '../contracts/index.js';
import { tallyCosts } from '../log/index.js';
import { isSafeId } from '../store/index.js';
import { buildNight, type NightView } from './night.js';
import { clean, oneLine } from './sanitize.js';

/** What the case store knows about one case; every part may be missing. */
export interface CaseRecord {
  caseId: string;
  case?: Case | undefined;
  caseFile?: CaseFile | undefined;
  arguments: Argument[];
  ruling?: Ruling | undefined;
  fixAttempts: FixAttempt[];
}

export interface ReportInputs {
  events: CourtEvent[];
  cases: CaseRecord[];
  precedents: Precedent[];
}

export type Outcome = 'fixed' | 'safe' | 'hung' | 'needs_human';

export interface Snippet {
  file: string;
  startLine: number;
  endLine: number;
  code: string;
}

export interface EvidenceView {
  id: string;
  kind: string;
  summary: string;
  snippet: Snippet | null;
}

export interface ArgumentView {
  side: Argument['side'];
  claims: string[];
  evidenceRefs: string[];
  attackPath: string | null;
}

export interface CaseView {
  id: string;
  page: string;
  title: string;
  rule: string;
  severity: string | null;
  file: string | null;
  line: number | null;
  sonarIssueKey: string | null;
  outcome: Outcome;
  verdict: Verdict | null;
  confidence: number | null;
  pattern: string | null;
  reasoning: string;
  citedPrecedents: string[];
  flagged: Snippet | null;
  evidence: EvidenceView[];
  arguments: ArgumentView[];
  prNumbers: number[];
  mergedPr: number | null;
  timeline: { at: string; agent: string; summary: string }[];
}

/** One agent's work over the night: the models it used and how many model calls it made. */
export interface AgentWork {
  agent: string;
  models: string[];
  calls: number;
}

export interface Stats {
  casesOnDocket: number | null;
  durationSeconds: number;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  restarts: number;
  /** First and last event of the run (ISO timestamps). */
  startedAt: string;
  endedAt: string;
  /** Keep-watch polls of SonarQube after the docket was done. */
  watchChecks: number;
  /** Agents that called a model, in the order they first did. */
  agents: AgentWork[];
}

export interface RunView {
  runId: string;
  /** Run date in the court's time zone (IST), like the runs/<date>/ directory. */
  date: string;
  stats: Stats;
  cases: CaseView[];
  precedents: Precedent[];
  /** What went wrong and when things happened. */
  night: NightView;
}

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** The optional, documented keys events carry in `data`; a bad value is ignored, not fatal. */
const EventDataSchema = z.object({
  totalCases: optional(z.number().int().nonnegative()),
  rule: optional(z.string().min(1)),
  severity: optional(z.string().min(1)),
  verdict: optional(VerdictSchema),
  confidence: optional(z.number().min(0).max(1)),
  reasoning: optional(z.string()),
  pattern: optional(PrecedentPatternSchema),
  citedPrecedents: optional(z.array(z.string().min(1))),
  prNumber: optional(z.number().int().positive()),
  usd: optional(z.number().nonnegative()),
  recheck: optional(z.enum(['ok', 'failed'])),
});
type EventData = z.infer<typeof EventDataSchema>;

const dataOf = (event: CourtEvent): EventData => EventDataSchema.parse(event.data ?? {});

/** The data and summary of the last event of one type. */
function last(events: readonly CourtEvent[], type: CourtEvent['type']) {
  const event = events.findLast((candidate) => candidate.type === type);
  return event === undefined ? undefined : { event, data: dataOf(event) };
}

function snippetOf(location: CaseFile['flaggedCode']): Snippet {
  return {
    file: clean(location.file),
    startLine: location.startLine,
    endLine: location.endLine,
    code: clean(location.snippet),
  };
}

function argumentViews(record: CaseRecord, events: readonly CourtEvent[]): ArgumentView[] {
  if (record.arguments.length > 0) {
    return record.arguments.map((argument) => ({
      side: argument.side,
      claims: argument.claims.map(clean),
      evidenceRefs: argument.evidenceRefs.map(clean),
      attackPath: argument.attackPath === undefined ? null : clean(argument.attackPath),
    }));
  }
  // Without a stored argument, the advocates' handoff lines are what was said.
  const sides = [
    ['prosecutor', 'prosecution'],
    ['defender', 'defense'],
  ] as const;
  return sides.flatMap(([agent, side]) => {
    const said = events.filter((e) => e.type === 'handoff' && e.agent === agent);
    if (said.length === 0) return [];
    const claims = said.map((e) => clean(e.summary));
    return [{ side, claims, evidenceRefs: [], attackPath: null }];
  });
}

/** The keep-watch's latest second look at a merged fix, when that look failed. */
function failedRecheck(events: readonly CourtEvent[]): CourtEvent | undefined {
  const latest = events.findLast((e) => dataOf(e).recheck !== undefined);
  return latest !== undefined && dataOf(latest).recheck === 'failed' ? latest : undefined;
}

function outcomeOf(
  events: readonly CourtEvent[],
  record: CaseRecord,
  verdict: Verdict | null,
): Outcome {
  // A fix that no longer holds needs a person, however well its pull request did.
  if (failedRecheck(events)) return 'needs_human';
  // "Fixed" means SonarQube passed: nothing else counts, whatever the case status claims.
  if (last(events, 'verify.passed') || record.fixAttempts.some((f) => f.outcome === 'passed')) {
    return 'fixed';
  }
  if (last(events, 'hung_jury') || record.case?.status === 'hung_jury') return 'hung';
  return verdict === 'SAFE' ? 'safe' : 'needs_human';
}

function prNumbersOf(events: readonly CourtEvent[], record: CaseRecord): number[] {
  const numbers = [
    ...record.fixAttempts.map((attempt) => attempt.prNumber),
    ...events.filter((e) => e.type === 'fix.pr_opened').map((e) => dataOf(e).prNumber),
  ];
  return [...new Set(numbers.filter((n) => n !== undefined))].sort((a, b) => a - b);
}

function mergedPrOf(events: readonly CourtEvent[], record: CaseRecord): number | null {
  const passed = record.fixAttempts.findLast((attempt) => attempt.outcome === 'passed');
  return last(events, 'verify.passed')?.data.prNumber ?? passed?.prNumber ?? null;
}

interface Judgement {
  verdict: Verdict | null;
  confidence: number | null;
  pattern: string | null;
  reasoning: string;
  citedPrecedents: string[];
}

function judgementOf(record: CaseRecord, events: readonly CourtEvent[]): Judgement {
  const event = last(events, 'ruling');
  const ruling = record.ruling;
  return {
    verdict: ruling?.verdict ?? event?.data.verdict ?? null,
    confidence: ruling?.confidence ?? event?.data.confidence ?? null,
    pattern: ruling?.pattern ?? event?.data.pattern ?? null,
    reasoning: clean(ruling?.reasoning ?? event?.data.reasoning ?? event?.event.summary ?? ''),
    citedPrecedents: (ruling?.citedPrecedents ?? event?.data.citedPrecedents ?? []).map(clean),
  };
}

/** The reason a human is needed, when the court gave one after the ruling. */
function openQuestion(events: readonly CourtEvent[], outcome: Outcome): string | undefined {
  if (outcome === 'fixed' || outcome === 'safe') return undefined;
  const event =
    failedRecheck(events) ??
    last(events, 'hung_jury')?.event ??
    last(events, 'verify.failed')?.event;
  return event === undefined ? undefined : clean(event.summary);
}

function caseView(record: CaseRecord, events: CourtEvent[], page: string): CaseView {
  const opened = last(events, 'case.opened');
  const judgement = judgementOf(record, events);
  const outcome = outcomeOf(events, record, judgement.verdict);
  const stored = record.case;
  const file = stored?.file ?? record.caseFile?.flaggedCode.file;
  return {
    id: clean(record.caseId),
    page,
    title: oneLine(stored?.message ?? opened?.event.summary ?? record.caseId, 140),
    rule: oneLine(stored?.rule ?? opened?.data.rule ?? 'unknown rule', 80),
    severity: clean(stored?.severity ?? opened?.data.severity ?? '') || null,
    file: file === undefined ? null : clean(file),
    line: stored?.line ?? record.caseFile?.flaggedCode.startLine ?? null,
    sonarIssueKey: stored === undefined ? null : clean(stored.sonarIssueKey),
    outcome,
    ...judgement,
    reasoning: openQuestion(events, outcome) ?? judgement.reasoning,
    flagged: record.caseFile === undefined ? null : snippetOf(record.caseFile.flaggedCode),
    evidence: (record.caseFile?.evidence ?? []).map((item) => ({
      id: clean(item.id),
      kind: item.kind,
      summary: clean(item.summary),
      snippet: item.location === undefined ? null : snippetOf(item.location),
    })),
    arguments: argumentViews(record, events),
    prNumbers: prNumbersOf(events, record),
    mergedPr: mergedPrOf(events, record),
    timeline: events
      .filter((e) => e.type !== 'cost')
      .map((e) => ({ at: e.ts, agent: e.agent, summary: oneLine(e.summary || e.type, 240) })),
  };
}

function costUsd(events: readonly CourtEvent[]): number | null {
  const calls = events.filter((e) => e.type === 'cost' && CostDataSchema.safeParse(e.data).success);
  const reported = calls.map((e) => dataOf(e).usd).filter((usd) => usd !== undefined);
  if (calls.length === 0 || reported.length < calls.length) return null;
  return Math.round(reported.reduce((sum, usd) => sum + usd, 0) * 100) / 100;
}

function agentWork(events: readonly CourtEvent[]): AgentWork[] {
  const byAgent = new Map<string, AgentWork>();
  for (const event of events) {
    if (event.type !== 'cost') continue;
    const cost = CostDataSchema.safeParse(event.data);
    if (!cost.success) continue;
    const work = byAgent.get(event.agent) ?? { agent: event.agent, models: [], calls: 0 };
    const model = clean(cost.data.model);
    byAgent.set(event.agent, {
      ...work,
      models: work.models.includes(model) ? work.models : [...work.models, model],
      calls: work.calls + 1,
    });
  }
  return [...byAgent.values()];
}

function statsOf(events: readonly CourtEvent[]): Stats {
  const times = events.map((e) => Date.parse(e.ts));
  const totals = tallyCosts(events);
  const crashes = events.filter((e) => e.type === 'run.crashed_detected').length;
  const resumed = events.some((e) => e.type === 'step.resumed');
  return {
    casesOnDocket: last(events, 'run.started')?.data.totalCases ?? null,
    durationSeconds: Math.round((Math.max(...times) - Math.min(...times)) / 1000),
    costUsd: costUsd(events),
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    // A hard kill may leave no crash line, only the resume that followed it.
    restarts: crashes === 0 && resumed ? 1 : crashes,
    startedAt: new Date(Math.min(...times)).toISOString(),
    endedAt: new Date(Math.max(...times)).toISOString(),
    watchChecks: events.filter((e) => e.type === 'heartbeat' && e.caseId === undefined).length,
    agents: agentWork(events),
  };
}

function casePage(caseId: string, index: number): string {
  return isSafeId(caseId) ? `case/${caseId}.html` : `case/unnamed-${index + 1}.html`;
}

/** The run's date in the court's time zone (IST), like the runs/<date>/ directory. */
export function reportDate(events: readonly CourtEvent[]): string {
  const first = events[0];
  if (first === undefined) throw new Error('the run has no events: nothing to report');
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
  return format.format(new Date(first.ts));
}

/** Merges events (what happened) with the store (the work products) into one sanitised view. */
export function buildRunView(inputs: ReportInputs): RunView {
  const first = inputs.events[0];
  if (first === undefined) throw new Error('the run has no events: nothing to report');
  const events = inputs.events.filter((e) => e.runId === first.runId);
  const records = new Map(inputs.cases.map((record) => [record.caseId, record]));
  const ids = new Set(events.flatMap((e) => (e.caseId === undefined ? [] : [e.caseId])));
  for (const id of records.keys()) ids.add(id);
  const cases = [...ids].map((caseId, index) =>
    caseView(
      records.get(caseId) ?? { caseId, arguments: [], fixAttempts: [] },
      events.filter((e) => e.caseId === caseId),
      casePage(caseId, index),
    ),
  );
  const stats = statsOf(events);
  return {
    runId: clean(first.runId),
    date: reportDate(events),
    stats,
    cases,
    night: buildNight(events, cases, stats.restarts),
    precedents: inputs.precedents.map((p) => ({
      ...p,
      id: clean(p.id),
      ruleKey: clean(p.ruleKey),
      summary: clean(p.summary),
      ...(p.overrules === undefined ? {} : { overrules: clean(p.overrules) }),
    })),
  };
}
