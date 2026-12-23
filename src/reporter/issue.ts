import { z } from 'zod';
import type { GitHubClient, Issue } from '../github/client.js';
import { oneLine } from './sanitize.js';
import type { Report, SafeVerdict } from './schema.js';

/**
 * The docket issue: one checkbox per SAFE verdict. The format is written and read only here.
 * Each line carries its own data in a hidden marker, so the approval action never has to parse
 * the human-readable (and untrusted) text.
 */
const ISSUE_KEY = /^[\w-]{1,100}$/;
const CASE_ID = /^[\w-]{1,120}$/;
const PROJECT_KEY = /^[\w.:-]{1,200}$/;
/** GitHub rejects issue bodies above 65536 characters. */
const MAX_BODY = 60_000;

const HEADER = /^<!-- night-court:docket v1 project=([\w.:-]{1,200}) date=(\d{4}-\d{2}-\d{2}) -->/;
const BOX =
  /^- \[([ xX])\] [^\n]*<!-- nc:case=([\w-]{1,120}) key=([\w-]{1,100}) data=([\w-]{1,4000}) -->[ \t\r]*$/;

const BoxDataSchema = z.object({
  rule: z.string().max(200),
  reason: z.string().max(400),
  confidence: z.number().min(0).max(1).nullable(),
});
export type BoxData = z.infer<typeof BoxDataSchema>;

export interface DocketBox extends BoxData {
  ticked: boolean;
  caseId: string;
  sonarIssueKey: string;
}

export interface Docket {
  project: string;
  date: string;
  boxes: DocketBox[];
}

/** Plain text as inert Markdown: no HTML, links, formatting or mentions. */
export function inert(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]~|]/g, '\\$&')
    .replaceAll('@', '@\u200B')
    .replaceAll('://', ':\u200B//');
}

const confidenceText = (confidence: number | null): string =>
  confidence === null ? 'n/a' : confidence.toFixed(2);

function approvable(verdict: SafeVerdict): verdict is SafeVerdict & { sonarIssueKey: string } {
  return (
    verdict.sonarIssueKey !== null &&
    ISSUE_KEY.test(verdict.sonarIssueKey) &&
    CASE_ID.test(verdict.caseId)
  );
}

function boxLine(verdict: SafeVerdict & { sonarIssueKey: string }): string {
  const data: BoxData = {
    rule: oneLine(verdict.rule, 80),
    reason: oneLine(verdict.reasoning),
    confidence: verdict.confidence,
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const file = inert(oneLine(verdict.file ?? 'unknown file', 160));
  return (
    `- [ ] #${verdict.caseId} ${inert(data.rule)} ${file} — ${inert(data.reason)} ` +
    `(conf ${confidenceText(data.confidence)}) ` +
    `<!-- nc:case=${verdict.caseId} key=${verdict.sonarIssueKey} data=${encoded} -->`
  );
}

/** "6h 06m": hours and zero-padded minutes, or just minutes under an hour. */
export function clock(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  if (h === 0) return `${minutes}m`;
  return `${h}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Trouble kinds that are a model failing to answer, which the court rides out. */
const OUTAGE_KINDS = new Set(['model_busy', 'quota']);

/**
 * The night as a short forecast, in plain text (not escaped): every surface (issue, Slack,
 * Discord) tells the same story and escapes it for its own markup.
 */
export interface MorningStory {
  /** "clear, 3 fixed overnight" / "overcast, no fixes, 19 need you". */
  sky: string;
  fixed: number;
  ruledSafe: number;
  needsYou: number;
  /** "Awake 4h 04m (offline 1h 21m, resumed from checkpoint) · 30 model outages survived". */
  awake: string;
  /** Worst first. */
  troubles: { title: string; handled: string }[];
}

export function morningStory(report: Report): MorningStory {
  const h = report.headline;
  const needsYou = h.hungJuries + h.needsHuman;
  const fixed = h.fixesMerged;
  let sky: string;
  if (fixed > 0) {
    sky =
      needsYou > 0
        ? `${fixed} fixed overnight, ${needsYou} need you`
        : `clear, ${fixed} fixed overnight`;
  } else {
    sky = needsYou > 0 ? `overcast, no fixes, ${needsYou} need you` : 'clear, nothing needs you';
  }
  const offline =
    h.downSeconds > 0
      ? ` (offline ${clock(h.downSeconds)}${h.restarts > 0 ? ', resumed from checkpoint' : ''})`
      : '';
  const outages = report.troubles
    .filter((t) => OUTAGE_KINDS.has(t.kind))
    .reduce((sum, t) => sum + t.count, 0);
  const awake = [
    `Awake ${clock(Math.max(0, h.durationSeconds - h.downSeconds))}${offline}`,
    ...(outages > 0 ? [`${outages} model outage${outages === 1 ? '' : 's'} survived`] : []),
  ].join(' · ');
  const troubles = report.troubles.map((t) => ({
    title: oneLine(t.title, 300).replace(/[.。]$/, ''),
    handled: oneLine(t.handled, 300),
  }));
  return { sky, fixed, ruledSafe: h.ruledSafe, needsYou, awake, troubles };
}

/** At most this many "what went wrong" lines in the issue; the docket site has them all. */
const MAX_ISSUE_TROUBLES = 5;

/** The night in a few lines, above the checkboxes: the forecast and what went wrong. */
export function morningSummary(report: Report, repo?: string): string[] {
  const story = morningStory(report);
  const where = repo === undefined ? '' : ` for ${inert(repo)}`;
  const lines = [
    `**Good morning. Overnight forecast${where}: ${inert(story.sky)}.**`,
    '',
    `- Fixed: ${story.fixed} · Ruled safe: ${story.ruledSafe} (tick to accept below) · ` +
      `Needs you: ${story.needsYou}`,
    `- ${inert(story.awake)} · ${report.headline.agentsMarkedSafe} findings closed by an agent`,
    '',
  ];
  if (story.troubles.length === 0) {
    return [...lines, '**What went wrong:** nothing. We checked.', ''];
  }
  const shown = story.troubles.slice(0, MAX_ISSUE_TROUBLES);
  const more = story.troubles.length - shown.length;
  return [
    ...lines,
    '**What went wrong**',
    ...shown.map((t) => `- ⚠ ${inert(t.title)} — ${inert(t.handled)}`),
    ...(more > 0 ? [`- …and ${more} more on the docket site`] : []),
    '',
  ];
}

/** "owner_repo" (SonarCloud's default key) as "owner/repo"; GitHub owners never hold "_". */
function repoFromSonarKey(sonarProject: string): string {
  const match = /^([A-Za-z0-9-]+)_([\w.-]+)$/.exec(sonarProject);
  return match === null ? sonarProject : `${match[1] ?? ''}/${match[2] ?? ''}`;
}

export function renderDocketIssue(
  report: Report,
  sonarProject: string,
): { title: string; body: string } {
  if (!PROJECT_KEY.test(sonarProject)) throw new Error('invalid Sonar project key');
  const lines = [
    `<!-- night-court:docket v1 project=${sonarProject} date=${report.date} -->`,
    ...(report.sample ? ['> **Sample data** — not a real night.', ''] : []),
    ...morningSummary(report, repoFromSonarKey(sonarProject)),
    `**Ruled safe: tick a box to accept it in SonarQube** (\`${sonarProject}\`). ` +
      `Only people with write access count. Unticking does not undo.`,
    '',
  ];
  let size = lines.join('\n').length;
  let listed = 0;
  for (const verdict of report.safeVerdicts.filter(approvable)) {
    const line = boxLine(verdict);
    if (size + line.length + 1 > MAX_BODY) break;
    lines.push(line);
    size += line.length + 1;
    listed += 1;
  }
  if (report.safeVerdicts.length === 0) lines.push('_No SAFE verdicts tonight._');
  const left = report.safeVerdicts.length - listed;
  if (left > 0) lines.push('', `_${left} SAFE verdict(s) not listed here: see the report._`);
  const suffix = report.sample ? ' (sample)' : '';
  return { title: `⚖️ Docket: night of ${report.date}${suffix}`, body: `${lines.join('\n')}\n` };
}

function decode(encoded: string): BoxData | undefined {
  try {
    const raw: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    return BoxDataSchema.safeParse(raw).data;
  } catch {
    return undefined;
  }
}

/** Reads a docket body; undefined when it is not one. Lines without a valid marker are ignored. */
export function parseDocket(body: string): Docket | undefined {
  const header = HEADER.exec(body);
  if (header === null) return undefined;
  const [, project = '', date = ''] = header;
  const boxes = new Map<string, DocketBox>();
  for (const line of body.split('\n')) {
    const match = BOX.exec(line);
    if (match === null) continue;
    const [, mark, caseId = '', sonarIssueKey = '', encoded = ''] = match;
    const data = decode(encoded);
    if (data === undefined || boxes.has(sonarIssueKey)) continue;
    boxes.set(sonarIssueKey, { ...data, ticked: mark !== ' ', caseId, sonarIssueKey });
  }
  return { project, date, boxes: [...boxes.values()] };
}

/**
 * Opens the night's docket issue unless this author already has one for the same project and date,
 * so a re-run never opens a second one.
 */
export async function createDocketIssue(
  github: GitHubClient,
  report: Report,
  options: { sonarProject: string; author: string },
): Promise<{ issue: Issue; created: boolean }> {
  const { title, body } = renderDocketIssue(report, options.sonarProject);
  const existing = (await github.listIssuesBy(options.author)).find((issue) => {
    const docket = parseDocket(issue.body);
    return docket?.project === options.sonarProject && docket.date === report.date;
  });
  if (existing !== undefined) return { issue: existing, created: false };
  return { issue: await github.createIssue(title, body), created: true };
}
