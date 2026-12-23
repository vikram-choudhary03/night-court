import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CaseSchema, SeveritySchema, type Case } from '../contracts/index.js';
import { SonarHttp, SonarApiError, type FetchLike, type SonarEvent } from './http.js';
import {
  SonarIssueEnvelopeSchema,
  SonarIssuesSearchSchema,
  SonarProjectStatusSchema,
  SonarRuleShowSchema,
  type SonarIssue,
} from './schemas.js';

export const SONARCLOUD_URL = 'https://sonarcloud.io';
export const DEFAULT_CACHE_ROOT = join('.omega', 'cache', 'sonar');
/** api/issues/search never returns more than this many results for one query. */
export const SONAR_MAX_RESULTS = 10_000;

/** Quality gate result of a pull request. PENDING: the PR has not been analysed yet. */
export type GateStatus = 'OK' | 'ERROR' | 'PENDING' | 'NONE';

export interface SonarClientOptions {
  /** Defaults to https://sonarcloud.io. */
  baseUrl?: string;
  /** Defaults to env SONAR_TOKEN. Sent as a Bearer token and never logged. */
  token?: string;
  /** Run id; GET responses are cached under `<cacheRoot>/<runId>/`. Defaults to a timestamp. */
  runId?: string;
  /** Defaults to `.omega/cache/sonar`. `false` turns the cache off. */
  cacheRoot?: string | false;
  fetch?: FetchLike;
  /** Clock in ms; defaults to Date.now. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Minimum gap between requests; defaults to 3000 ms. */
  minIntervalMs?: number;
  /** Retries after the first attempt; defaults to 4. */
  maxRetries?: number;
  /** First backoff delay, doubled on each retry; defaults to 3000 ms. */
  backoffMs?: number;
  /** Issues per page, 1..500; defaults to 100. */
  pageSize?: number;
  onEvent?: (event: SonarEvent) => void;
}

export interface SearchOptions {
  /** Only issues carrying any of these tags (e.g. `former-hotspot`). */
  tags?: readonly string[];
  /** Skip the run's response cache: the keep-watch must see today's issues. */
  fresh?: boolean;
}

export interface AcceptResult {
  issueKey: string;
  /** False when the issue was already accepted. */
  transitioned: boolean;
  /** False when the same comment was already on the issue. */
  commented: boolean;
}

/** One unresolved issue SonarQube reports on a pull request. */
export interface PrIssue {
  key: string;
  rule: string;
  /** Highest impact severity, or `UNKNOWN` when Sonar gave no impact. */
  severity: string;
  file: string;
  line?: number;
  message: string;
}

export interface SonarRule {
  key: string;
  name: string;
  /** Plain text; empty when Sonar returned none (e.g. without a token). */
  description: string;
}

export interface SonarClient {
  /** One rule's name and description (SonarQube Cloud scopes rules by organization). */
  getRule(ruleKey: string, organization: string): Promise<SonarRule>;
  /** Unresolved issues on a pull request (all are new code), for appeal evidence. */
  listPrIssues(projectKey: string, prNumber: number): Promise<PrIssue[]>;
  searchSecurityIssues(projectKey: string, options?: SearchOptions): Promise<Case[]>;
  prGateStatus(projectKey: string, prNumber: number): Promise<GateStatus>;
  /** With `projectKey`, refuses an issue that belongs to any other project. */
  acceptIssue(
    issueKey: string,
    comment: string,
    options?: { projectKey?: string },
  ): Promise<AcceptResult>;
}

/** Removes trailing `/` characters without a regex (Sonar typescript:S8786, backtracking). */
export function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

export function createSonarClient(options: SonarClientOptions = {}): SonarClient {
  const now = options.now ?? Date.now;
  const onEvent = options.onEvent ?? (() => undefined);
  const pageSize = options.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new RangeError(`pageSize must be an integer from 1 to 500, got ${pageSize}`);
  }
  const token = options.token ?? process.env.SONAR_TOKEN;
  const runId = options.runId ?? `run-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
  const cacheRoot = options.cacheRoot ?? DEFAULT_CACHE_ROOT;

  const http = new SonarHttp({
    baseUrl: stripTrailingSlashes(options.baseUrl ?? SONARCLOUD_URL),
    token: token === undefined || token === '' ? undefined : token,
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    now,
    sleep: options.sleep ?? ((ms) => delay(ms)),
    cacheDir: cacheRoot === false ? undefined : join(cacheRoot, runId),
    minIntervalMs: options.minIntervalMs ?? 3000,
    maxRetries: options.maxRetries ?? 4,
    backoffMs: options.backoffMs ?? 3000,
    onEvent,
  });

  async function searchSecurityIssues(
    projectKey: string,
    { tags = [], fresh = false }: SearchOptions = {},
  ): Promise<Case[]> {
    const params: Record<string, string> = {
      componentKeys: projectKey,
      impactSoftwareQualities: 'SECURITY',
      issueStatuses: 'OPEN',
      ps: String(pageSize),
    };
    if (tags.length > 0) params.tags = tags.join(',');

    const byKey = new Map<string, Case>();
    for (let page = 1; ; page++) {
      const result = await http.get(
        'api/issues/search',
        { ...params, p: String(page) },
        SonarIssuesSearchSchema,
        { cache: !fresh },
      );
      for (const issue of result.issues) {
        const mapped = issueToCase(issue, projectKey);
        if (mapped.ok) byKey.set(issue.key, mapped.case);
        else onEvent({ type: 'issue_skipped', issueKey: issue.key, reason: mapped.reason });
      }
      const fetched = page * pageSize;
      if (result.issues.length === 0 || fetched >= result.paging.total) break;
      if (fetched >= SONAR_MAX_RESULTS) {
        onEvent({ type: 'results_truncated', total: result.paging.total, fetched });
        break;
      }
    }
    return [...byKey.values()];
  }

  async function prGateStatus(projectKey: string, prNumber: number): Promise<GateStatus> {
    if (!Number.isInteger(prNumber) || prNumber < 1) {
      throw new RangeError(`prNumber must be a positive integer, got ${prNumber}`);
    }
    try {
      // Never cached: the Verifier polls this until the analysis lands.
      const result = await http.get(
        'api/qualitygates/project_status',
        { projectKey, pullRequest: String(prNumber) },
        SonarProjectStatusSchema,
        { cache: false },
      );
      const { status } = result.projectStatus;
      // WARN no longer exists on SonarQube Cloud; treat it as not passing.
      return status === 'WARN' ? 'ERROR' : status;
    } catch (error) {
      // Sonar answers 404 "... of pull request 'N' not found" until the PR's analysis arrives.
      if (error instanceof SonarApiError && error.status === 404) return 'PENDING';
      throw error;
    }
  }

  async function listPrIssues(projectKey: string, prNumber: number): Promise<PrIssue[]> {
    if (!Number.isInteger(prNumber) || prNumber < 1) {
      throw new RangeError(`prNumber must be a positive integer, got ${prNumber}`);
    }
    const byKey = new Map<string, PrIssue>();
    for (let page = 1; ; page++) {
      // Never cached: the PR's issues change with every push.
      const result = await http.get(
        'api/issues/search',
        {
          componentKeys: projectKey,
          pullRequest: String(prNumber),
          resolved: 'false',
          ps: String(pageSize),
          p: String(page),
        },
        SonarIssuesSearchSchema,
        { cache: false },
      );
      for (const issue of result.issues) {
        const entry: PrIssue = {
          key: issue.key,
          rule: issue.rule,
          severity: issue.impacts[0]?.severity ?? 'UNKNOWN',
          file: componentPath(issue.component, issue.project ?? projectKey),
          message: issue.message,
        };
        if (issue.line !== undefined) entry.line = issue.line;
        byKey.set(issue.key, entry);
      }
      const fetched = page * pageSize;
      if (result.issues.length === 0 || fetched >= result.paging.total) break;
      if (fetched >= SONAR_MAX_RESULTS) break;
    }
    return [...byKey.values()];
  }

  async function acceptIssue(
    issueKey: string,
    comment: string,
    { projectKey }: { projectKey?: string } = {},
  ): Promise<AcceptResult> {
    if (!http.hasToken) throw new Error('acceptIssue needs SONAR_TOKEN to be set');
    const text = comment.trim();
    if (text === '') throw new Error('acceptIssue needs a non-empty comment');

    // Read the current state first so a re-run after a crash neither fails nor double-comments.
    const lookup = await http.get(
      'api/issues/search',
      { issues: issueKey, additionalFields: 'comments,transitions' },
      SonarIssuesSearchSchema,
      { cache: false },
    );
    const issue = lookup.issues.find((i) => i.key === issueKey);
    if (issue === undefined) throw new Error(`Sonar issue ${issueKey} not found`);
    const owner = issue.project ?? issue.component.split(':')[0];
    if (projectKey !== undefined && owner !== projectKey) {
      throw new Error(`Sonar issue ${issueKey} is not in project ${projectKey}`);
    }

    let transitioned = false;
    if (!isAccepted(issue)) {
      if (issue.transitions !== undefined && !issue.transitions.includes('accept')) {
        const state = issue.issueStatus ?? issue.status ?? 'unknown';
        throw new Error(
          `Sonar issue ${issueKey} (status ${state}) offers no 'accept' transition; ` +
            'it may be resolved already or the token may lack the Administer Issues permission',
        );
      }
      await http.post(
        'api/issues/do_transition',
        { issue: issueKey, transition: 'accept' },
        SonarIssueEnvelopeSchema,
      );
      transitioned = true;
    }

    let commented = false;
    if (!issue.comments.some((c) => c.markdown?.trim() === text)) {
      await http.post(
        'api/issues/add_comment',
        { issue: issueKey, text },
        SonarIssueEnvelopeSchema,
      );
      commented = true;
    }
    return { issueKey, transitioned, commented };
  }

  async function getRule(ruleKey: string, organization: string): Promise<SonarRule> {
    const { rule } = await http.get(
      'api/rules/show',
      { key: ruleKey, organization },
      SonarRuleShowSchema,
    );
    const sections = rule.descriptionSections.map((section) => section.content).join('\n');
    const html = sections || rule.htmlDesc || rule.mdDesc || '';
    return { key: rule.key, name: rule.name, description: htmlToText(html) };
  }

  return { searchSecurityIssues, prGateStatus, listPrIssues, acceptIssue, getRule };
}

/** Drops tags and decodes the common entities without a regex (no backtracking). */
export function htmlToText(html: string): string {
  let text = '';
  let inTag = false;
  for (const char of html) {
    if (char === '<') inTag = true;
    else if (char === '>' && inTag) {
      inTag = false;
      text += ' ';
    } else if (!inTag) text += char;
  }
  const decoded = text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
  return decoded
    .split('\n')
    .map((line) => line.split(' ').filter(Boolean).join(' '))
    .filter(Boolean)
    .join('\n');
}

function isAccepted(issue: SonarIssue): boolean {
  return issue.issueStatus === 'ACCEPTED' || issue.resolution === 'WONTFIX';
}

export type MappedIssue = { ok: true; case: Case } | { ok: false; reason: string };

/** Map one Sonar issue to a court Case; issues without a SECURITY impact are rejected. */
export function issueToCase(issue: SonarIssue, projectKey: string): MappedIssue {
  const impact = issue.impacts.find((i) => i.softwareQuality === 'SECURITY');
  if (impact === undefined) return { ok: false, reason: 'no SECURITY impact' };
  const severity = SeveritySchema.safeParse(impact.severity);
  if (!severity.success) return { ok: false, reason: `unknown severity ${impact.severity}` };

  const candidate: Case = {
    id: caseIdFor(issue.key),
    sonarIssueKey: issue.key,
    rule: issue.rule,
    severity: severity.data,
    file: componentPath(issue.component, issue.project ?? projectKey),
    line: issue.line,
    message: issue.message,
    tags: issue.tags,
    status: 'open',
  };
  if (candidate.line === undefined) delete candidate.line;
  return { ok: true, case: CaseSchema.parse(candidate) };
}

/** Stable case id for a Sonar issue key, safe to use in branch names and file paths. */
export function caseIdFor(issueKey: string): string {
  return `case-${issueKey.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** `project:src/a.py` -> `src/a.py`; a project-level component keeps its key. */
export function componentPath(component: string, projectKey: string): string {
  const prefix = `${projectKey}:`;
  if (component.startsWith(prefix) && component.length > prefix.length) {
    return component.slice(prefix.length);
  }
  return component;
}
