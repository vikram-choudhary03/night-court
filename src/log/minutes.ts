import { rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { AgentName, CourtEvent } from '../contracts/events.js';
import { CostDataSchema } from '../contracts/events.js';
import { VerdictSchema } from '../contracts/ruling.js';
import { DEFAULT_TIME_ZONE, MINUTES_FILE, wallClock } from './config.js';
import { CostTally, type CostTotals } from './cost.js';
import { readEvents } from './events-file.js';

export interface MinutesOptions {
  /** IANA zone the clock column is shown in; defaults to Asia/Kolkata (IST). */
  timeZone?: string;
}

/** Badge shown before each agent's name in the minutes and the terminal view. */
export const AGENT_BADGES: Readonly<Record<AgentName, string>> = {
  bailiff: '🛎️',
  investigator: '🔍',
  prosecutor: '⚔️',
  defender: '🛡️',
  judge: '⚖️',
  fixer: '🔧',
  verifier: '✅',
  clerk: '📜',
  reporter: '📰',
  system: '🏛️',
};

const AGENT_COLUMN = 'investigator'.length;

/** What the minutes read from a ruling event's `data` when the summary is empty. */
const RulingDataSchema = z.object({
  rule: z.string().min(1).optional(),
  verdict: VerdictSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  citedPrecedents: z.array(z.string().min(1)).optional(),
});
type RulingData = z.infer<typeof RulingDataSchema>;

function rulingData(event: CourtEvent): RulingData {
  const parsed = RulingDataSchema.safeParse(event.data ?? {});
  return parsed.success ? parsed.data : {};
}

function caseLabel(event: CourtEvent, rule: string | undefined): string {
  if (event.caseId === undefined) return '';
  const id = event.caseId.replace(/^case-/, '');
  return rule === undefined ? `Case #${id}` : `Case #${id} (${rule})`;
}

function rulingText(event: CourtEvent, summary: string): string {
  const data = rulingData(event);
  const cites =
    data.citedPrecedents !== undefined && data.citedPrecedents.length > 0
      ? ` — cites ${data.citedPrecedents.join(', ')}`
      : '';
  if (summary !== '') return /\bcites\b/.test(summary) ? summary : `${summary}${cites}`;
  const verdict = [
    data.verdict ?? 'ruling',
    data.confidence === undefined ? '' : `confidence ${data.confidence.toFixed(2)}`,
  ]
    .filter((part) => part !== '')
    .join(', ');
  const label = caseLabel(event, data.rule);
  const prefix = label === '' ? '' : label + ': ';
  return `${prefix}${verdict}${cites}`;
}

const tokens = (count: number): string => count.toLocaleString('en-US');

function costText(event: CourtEvent, running: CostTotals | undefined): string {
  const parsed = CostDataSchema.safeParse(event.data);
  if (!parsed.success) return event.summary;
  const { model, inputTokens, outputTokens } = parsed.data;
  const call = `${model}: ${tokens(inputTokens)} in / ${tokens(outputTokens)} out tokens`;
  const total =
    running === undefined
      ? ''
      : ` (run total ${tokens(running.inputTokens)} in / ${tokens(running.outputTokens)} out)`;
  return `💰 ${call}${total}`;
}

function bodyText(event: CourtEvent, running: CostTotals | undefined): string {
  const summary = event.summary.replaceAll(/\s+/g, ' ').trim();
  if (event.type === 'cost') return costText(event, running);
  if (event.type === 'ruling') return rulingText(event, summary);
  if (summary !== '') return summary;
  const label = caseLabel(event, undefined);
  return label === '' ? event.type : `${label}: ${event.type}`;
}

/**
 * One line of court minutes, e.g.
 * `01:42:07  ⚖️ JUDGE         Case #17 (python:S4790): SAFE, confidence 0.91 — cites P-3`.
 * `running` is the cost total after this event, shown on cost lines.
 */
export function renderMinuteLine(
  event: CourtEvent,
  options: MinutesOptions & { running?: CostTotals } = {},
): string {
  const { clock } = wallClock(new Date(event.ts), options.timeZone ?? DEFAULT_TIME_ZONE);
  const agent = `${AGENT_BADGES[event.agent]} ${event.agent.toUpperCase().padEnd(AGENT_COLUMN)}`;
  return `${clock}  ${agent}  ${bodyText(event, options.running)}`;
}

function fenceFor(lines: readonly string[]): string {
  const longestRun = Math.max(
    0,
    ...lines.flatMap((line) => line.match(/`+/g) ?? []).map((run) => run.length),
  );
  return '`'.repeat(Math.max(3, longestRun + 1));
}

function costTable(totals: CostTotals): string[] {
  if (totals.calls === 0) return ['No model calls recorded.'];
  return [
    '| Model | Calls | Input tokens | Output tokens |',
    '| --- | ---: | ---: | ---: |',
    ...totals.byModel.map(
      (entry) =>
        `| ${entry.model} | ${entry.calls} | ${tokens(entry.inputTokens)} | ${tokens(entry.outputTokens)} |`,
    ),
    `| **Total** | ${totals.calls} | ${tokens(totals.inputTokens)} | ${tokens(totals.outputTokens)} |`,
  ];
}

function rulingTally(events: readonly CourtEvent[]): string[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.type !== 'ruling') continue;
    const verdict = rulingData(event).verdict ?? 'unrecorded';
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  }
  if (counts.size === 0) return ['No rulings yet.'];
  return [...counts].map(([verdict, count]) => `- ${verdict}: ${count}`);
}

/** Court minutes (Markdown) for a run: a chronological record, then rulings and costs. */
export function renderMinutes(
  events: readonly CourtEvent[],
  options: MinutesOptions & { runId?: string } = {},
): string {
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  const runId = options.runId ?? events[0]?.runId ?? 'unknown';
  const tally = new CostTally();
  const record: string[] = [];
  let day: string | undefined;
  for (const event of events) {
    const { date } = wallClock(new Date(event.ts), timeZone);
    if (date !== day) {
      if (day !== undefined) record.push('');
      record.push(`── ${date} ──`);
      day = date;
    }
    const counted = tally.addEvent(event);
    record.push(
      renderMinuteLine(event, { timeZone, running: counted ? tally.totals() : undefined }),
    );
  }

  const fence = fenceFor(record);
  return [
    `# Court minutes — run ${runId}`,
    '',
    `Times are shown in ${timeZone}. ${events.length} event${events.length === 1 ? '' : 's'} recorded.`,
    '',
    '## Record',
    '',
    ...(events.length === 0 ? ['No events recorded yet.'] : [`${fence}text`, ...record, fence]),
    '',
    '## Rulings',
    '',
    ...rulingTally(events),
    '',
    '## Model usage',
    '',
    ...costTable(tally.totals()),
    '',
  ].join('\n');
}

/**
 * Renders runs/<date>/<runId>/events.jsonl into minutes.md next to it. The file is replaced
 * atomically, so a reader never sees half of it. Returns the minutes path.
 */
export async function writeMinutes(runDir: string, options: MinutesOptions = {}): Promise<string> {
  const events = await readEvents(runDir);
  const target = join(runDir, MINUTES_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(
    temp,
    renderMinutes(events, { ...options, runId: events[0]?.runId ?? basename(runDir) }),
  );
  await rename(temp, target);
  return target;
}
