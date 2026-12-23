/**
 * Facts about a flagged GitHub Actions workflow, read by code rather than by a model: who can trigger it,
 * with which permissions and secrets, and which job and step the issue is in.
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument, stringify } from 'yaml';
import type { WorkflowContext } from '../contracts/index.js';

const MAX_BLOCK_CHARS = 3000;
const NOT_SET = 'not set (the repository default applies)';

export function isWorkflowPath(path: string): boolean {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.length === 3 &&
    parts[0] === '.github' &&
    parts[1] === 'workflows' &&
    (name.endsWith('.yml') || name.endsWith('.yaml'))
  );
}

type Mapping = Record<string, unknown>;

const asMapping = (value: unknown): Mapping =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Mapping) : {};

const block = (value: unknown): string => stringify(value).trim().slice(0, MAX_BLOCK_CHARS);

const permissionsText = (value: unknown): string => (value === undefined ? NOT_SET : block(value));

function triggerNames(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return Object.keys(asMapping(on));
}

/** What a pull request from a fork, or another outsider, can do with these triggers. */
export function forkExposure(triggers: readonly string[]): string {
  const has = (name: string): boolean => triggers.includes(name);
  const notes: string[] = [];
  if (has('pull_request')) {
    notes.push(
      'pull_request: runs for forked PRs, with a read-only GITHUB_TOKEN and no repository secrets.',
    );
  }
  if (has('pull_request_target')) {
    notes.push(
      'pull_request_target: runs for forked PRs in the base repository, with its secrets and token.',
    );
  }
  if (has('workflow_run')) {
    notes.push('workflow_run: can follow a run started by a forked PR, and has secrets.');
  }
  if (has('issues') || has('issue_comment')) {
    notes.push('issues / issue_comment: any GitHub user can trigger it, and it has secrets.');
  }
  if (has('workflow_call')) {
    notes.push('workflow_call: whether forks reach it depends on the calling workflow.');
  }
  return notes.length === 0
    ? 'Forked PRs do not run it: it has no pull request trigger.'
    : notes.join(' ');
}

/** `secrets.NAME` references anywhere inside `value`, plus `secrets: inherit`. */
function secretsIn(value: unknown): string[] {
  const text = JSON.stringify(value) ?? '';
  const names = [...text.matchAll(/\bsecrets\.([A-Za-z_][\w-]{0,99})/g)].map((m) => m[1] ?? '');
  if (asMapping(value)['secrets'] === 'inherit') names.push('inherit (every secret)');
  return names;
}

/** Variable names, with the value only when it is an expression: a literal could be a credential. */
function envOf(value: unknown): string[] {
  return Object.entries(asMapping(asMapping(value)['env'])).map(([name, v]) =>
    typeof v === 'string' && v.includes('${{') ? `${name}=${v}` : name,
  );
}

interface Located {
  readonly jobId: string;
  readonly stepIndex: number | undefined;
}

/** The job, and the step if any, whose source lines include `line`. */
function locate(text: string, line: number): Located | undefined {
  const lineCounter = new LineCounter();
  const jobs = parseDocument(text, { lineCounter }).get('jobs', true);
  if (!isMap(jobs)) return undefined;
  const covers = (start: number, end: number): boolean =>
    line >= lineCounter.linePos(start).line &&
    line <= lineCounter.linePos(Math.max(start, end - 1)).line;
  for (const { key, value } of jobs.items) {
    if (!isScalar(key) || !isMap(value) || !key.range || !value.range) continue;
    if (!covers(key.range[0], value.range[1])) continue;
    const steps = value.get('steps', true);
    const index = isSeq(steps)
      ? steps.items.findIndex((s) => isMap(s) && s.range && covers(s.range[0], s.range[1]))
      : -1;
    return { jobId: String(key.value), stepIndex: index < 0 ? undefined : index };
  }
  return undefined;
}

function jobFacts(
  workflow: Mapping,
  jobId: string,
  stepIndex: number | undefined,
): NonNullable<WorkflowContext['job']> {
  const job = asMapping(asMapping(workflow['jobs'])[jobId]);
  const steps = Array.isArray(job['steps']) ? job['steps'] : [];
  const step = stepIndex === undefined ? undefined : steps[stepIndex];
  const env = [...envOf(workflow), ...envOf(job), ...envOf(step)];
  return {
    id: jobId,
    permissions: permissionsText(job['permissions']),
    secrets: [...new Set([...secretsIn(job), ...secretsIn(workflow['env'])])],
    env: [...new Set(env)],
    ...(job['if'] === undefined ? {} : { condition: String(job['if']) }),
    ...(job['uses'] === undefined ? {} : { uses: String(job['uses']) }),
    ...(step === undefined ? {} : { step: block(step) }),
  };
}

/** `undefined` when the file is not a readable workflow. */
export function workflowContext(text: string, line: number): WorkflowContext | undefined {
  const document = parseDocument(text);
  if (document.errors.length > 0) return undefined;
  let workflow: Mapping;
  try {
    workflow = asMapping(document.toJS());
  } catch {
    return undefined; // e.g. a file that expands too many aliases
  }
  if (workflow['on'] === undefined) return undefined;
  const triggers = triggerNames(workflow['on']);
  const found = locate(text, line);
  const jobs = Object.entries(asMapping(workflow['jobs']));
  return {
    triggers,
    on: block(workflow['on']),
    permissions: permissionsText(workflow['permissions']),
    jobPermissions: Object.fromEntries(
      jobs.map(([id, job]) => [id, permissionsText(asMapping(job)['permissions'])]),
    ),
    forkPullRequests: forkExposure(triggers),
    ...(found === undefined ? {} : { job: jobFacts(workflow, found.jobId, found.stepIndex) }),
  };
}

/** One line for the evidence list; the details are in `caseFile.workflow`. */
export function workflowSummary(facts: WorkflowContext): string {
  const where = facts.job === undefined ? 'outside any job' : `in job ${facts.job.id}`;
  return (
    `Workflow facts (see workflow): triggers ${facts.triggers.join(', ')}; flagged line ${where}; ` +
    facts.forkPullRequests
  );
}
