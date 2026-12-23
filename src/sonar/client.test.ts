import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SonarApiError,
  caseIdFor,
  componentPath,
  createSonarClient,
  issueToCase,
  type FetchLike,
  type SonarClientOptions,
  type SonarEvent,
} from './index.js';
import { SonarIssueSchema } from './schemas.js';
import { stripTrailingSlashes } from './client.js';

describe('stripTrailingSlashes', () => {
  it.each([
    ['https://sonarcloud.io', 'https://sonarcloud.io'],
    ['https://sonarcloud.io/', 'https://sonarcloud.io'],
    ['https://sonarcloud.io///', 'https://sonarcloud.io'],
    ['///', ''],
    ['', ''],
  ])('turns %j into %j', (input, expected) => {
    expect(stripTrailingSlashes(input)).toBe(expected);
  });
});

/** A value that is obviously not a real credential. */
const TEST_TOKEN = 'test-token-not-real';
const PROJECT = 'vikram-choudhary03_streamlink';
const ISSUE = 'AaKYj7Smf69cmf-_Z1yG';
const COMMENT = 'Accepted by night-court: precedent P-8';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

type Reply = { status?: number; body: string; headers?: Record<string, string> } | Error;
const reply = (name: string, status = 200): Reply => ({ status, body: fixture(name) });

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  form: URLSearchParams | undefined;
}

/** A scripted SonarQube Cloud: answers each request with the next reply and records it. */
function fakeSonar(replies: Reply[]) {
  const calls: Call[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({
      method: init.method ?? 'GET',
      url: new URL(url),
      headers: init.headers as Record<string, string>,
      form: typeof init.body === 'string' ? new URLSearchParams(init.body) : undefined,
    });
    const next = replies.shift();
    if (next === undefined) return Promise.reject(new Error(`unexpected request ${url}`));
    if (next instanceof Error) return Promise.reject(next);
    const contentType = next.body.trimStart().startsWith('<') ? 'text/html' : 'application/json';
    const headers = { 'content-type': contentType, ...next.headers };
    return Promise.resolve(new Response(next.body, { status: next.status ?? 200, headers }));
  };
  return { fetch, calls, remaining: () => replies.length };
}

let cacheRoot: string;
let clock: number;
let sleeps: number[];
let events: SonarEvent[];

beforeEach(async () => {
  cacheRoot = await mkdtemp(join(tmpdir(), 'sonar-cache-'));
  clock = 1_800_000_000_000;
  sleeps = [];
  events = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(cacheRoot, { recursive: true, force: true });
});

function client(replies: Reply[], options: SonarClientOptions = {}) {
  const sonar = fakeSonar(replies);
  const api = createSonarClient({
    token: TEST_TOKEN,
    runId: 'run-1',
    cacheRoot,
    fetch: sonar.fetch,
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    onEvent: (event) => events.push(event),
    pageSize: 2,
    ...options,
  });
  return { api, sonar };
}

describe('searchSecurityIssues', () => {
  it('skips the run cache when asked for fresh results', async () => {
    const pages = () => [reply('issues-search-page1.json'), reply('issues-search-page2.json')];
    const { api, sonar } = client([...pages(), ...pages()]);
    await api.searchSecurityIssues(PROJECT);
    await api.searchSecurityIssues(PROJECT);
    expect(sonar.calls).toHaveLength(2);
    await api.searchSecurityIssues(PROJECT, { fresh: true });
    expect(sonar.calls).toHaveLength(4);
  });

  it('pages through open SECURITY issues and maps them to cases', async () => {
    const { api, sonar } = client([
      reply('issues-search-page1.json'),
      reply('issues-search-page2.json'),
    ]);
    const cases = await api.searchSecurityIssues(PROJECT);

    expect(cases).toHaveLength(3);
    expect(cases[0]).toEqual({
      id: `case-${ISSUE}`,
      sonarIssueKey: ISSUE,
      rule: 'python:S5332',
      severity: 'LOW',
      file: 'src/streamlink/validate/_validators.py',
      line: 535,
      message: 'Using HTTP protocol is insecure. Use HTTPS instead.',
      tags: ['cryptography', 'cwe', 'former-hotspot'],
      status: 'open',
    });
    expect(cases.map((c) => c.severity)).toEqual(['LOW', 'HIGH', 'MEDIUM']);
    expect(cases[2]?.file).toBe('.github/workflows/release.yml');

    const [first, second] = sonar.calls;
    expect(first?.url.pathname).toBe('/api/issues/search');
    expect(Object.fromEntries(first?.url.searchParams ?? [])).toEqual({
      componentKeys: PROJECT,
      impactSoftwareQualities: 'SECURITY',
      issueStatuses: 'OPEN',
      ps: '2',
      p: '1',
    });
    expect(second?.url.searchParams.get('p')).toBe('2');
    expect(first?.headers.Authorization).toBe(`Bearer ${TEST_TOKEN}`);
    // The second page waited for the 3 s throttle.
    expect(sleeps).toEqual([3000]);
  });

  it('filters by tags', async () => {
    const { api, sonar } = client([reply('issues-search-former-hotspot.json')], { pageSize: 100 });
    const cases = await api.searchSecurityIssues(PROJECT, { tags: ['former-hotspot', 'cwe'] });

    expect(sonar.calls[0]?.url.searchParams.get('tags')).toBe('former-hotspot,cwe');
    expect(cases).toHaveLength(2);
    expect(cases.every((c) => c.tags.includes('former-hotspot'))).toBe(true);
  });

  it('serves repeated GETs of the same run from the cache', async () => {
    const first = client([reply('issues-search-page1.json'), reply('issues-search-page2.json')]);
    const fresh = await first.api.searchSecurityIssues(PROJECT);

    const again = client([]);
    expect(await again.api.searchSecurityIssues(PROJECT)).toEqual(fresh);
    expect(again.sonar.calls).toHaveLength(0);
    expect(events.filter((e) => e.type === 'cache_hit')).toHaveLength(2);

    const nextRun = client([reply('issues-search-page1.json'), reply('issues-search-page2.json')], {
      runId: 'run-2',
    });
    await nextRun.api.searchSecurityIssues(PROJECT);
    expect(nextRun.sonar.calls).toHaveLength(2);
  });

  it('skips issues it cannot turn into a case and reports why', async () => {
    const page = JSON.parse(fixture('issues-search-page2.json')) as {
      issues: { impacts: unknown[] }[];
    };
    const [issue] = page.issues;
    if (issue === undefined) throw new Error('fixture has no issue');
    page.issues = [
      { ...issue, impacts: [] },
      { ...issue, impacts: [{ softwareQuality: 'SECURITY', severity: 'CRITICAL' }] },
    ];
    const { api } = client([{ body: JSON.stringify({ ...page, paging: { ...pagingOf(1, 2) } }) }]);

    expect(await api.searchSecurityIssues(PROJECT)).toEqual([]);
    expect(events.filter((e) => e.type === 'issue_skipped')).toEqual([
      { type: 'issue_skipped', issueKey: 'AaKYj7U8f69cmf-_Z1yn', reason: 'no SECURITY impact' },
      {
        type: 'issue_skipped',
        issueKey: 'AaKYj7U8f69cmf-_Z1yn',
        reason: 'unknown severity CRITICAL',
      },
    ]);
  });

  it('stops on an empty page and at the 10,000 result limit', async () => {
    const empty = client([{ body: JSON.stringify({ paging: pagingOf(1, 50), issues: [] }) }]);
    expect(await empty.api.searchSecurityIssues(PROJECT)).toEqual([]);

    const oneIssuePage = JSON.parse(fixture('issues-search-page2.json')) as { issues: unknown[] };
    const huge = { ...oneIssuePage, paging: { pageIndex: 1, pageSize: 500, total: 20_000 } };
    const pages = Array.from({ length: 20 }, () => ({ body: JSON.stringify(huge) }));
    const { api, sonar } = client(pages, { pageSize: 500, cacheRoot: false });

    expect(await api.searchSecurityIssues(PROJECT)).toHaveLength(1);
    expect(sonar.calls).toHaveLength(20);
    expect(events).toContainEqual({ type: 'results_truncated', total: 20_000, fetched: 10_000 });
  });

  it('rejects a page size Sonar would refuse', () => {
    expect(() => client([], { pageSize: 501 })).toThrow(RangeError);
    expect(() => client([], { pageSize: 0 })).toThrow(RangeError);
  });
});

function pagingOf(pageIndex: number, total: number) {
  return { pageIndex, pageSize: 2, total };
}

describe('rate limits and flaky responses', () => {
  it('retries a 429 after Retry-After, then succeeds', async () => {
    const { api, sonar } = client(
      [
        { status: 429, body: fixture('rate-limited.json'), headers: { 'retry-after': '7' } },
        reply('issues-search-former-hotspot.json'),
      ],
      { pageSize: 100 },
    );
    expect(await api.searchSecurityIssues(PROJECT)).toHaveLength(2);
    expect(sonar.calls).toHaveLength(2);
    expect(sleeps).toEqual([7000]);
    expect(events).toContainEqual({
      type: 'retry',
      method: 'GET',
      path: 'api/issues/search',
      attempt: 1,
      reason: 'HTTP 429',
      delayMs: 7000,
    });
  });

  it('backs off exponentially on 5xx, HTML and network errors', async () => {
    const { api } = client(
      [
        { status: 503, body: fixture('maintenance.html') },
        { status: 200, body: fixture('maintenance.html') },
        new TypeError('fetch failed'),
        reply('gate-ok.json'),
      ],
      { backoffMs: 1000, minIntervalMs: 0 },
    );
    expect(await api.prGateStatus('vikram-choudhary03_night-court', 5)).toBe('OK');
    expect(sleeps).toEqual([1000, 2000, 4000]);
    expect(events.filter((e) => e.type === 'retry').map((e) => e.reason)).toEqual([
      'HTTP 503',
      'HTML response (HTTP 200)',
      'network error: fetch failed',
    ]);
  });

  it('gives up after maxRetries', async () => {
    const limited = { status: 429, body: fixture('rate-limited.json') };
    const { api, sonar } = client([limited, limited, limited], { maxRetries: 2 });
    const error = await api.prGateStatus(PROJECT, 1).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SonarApiError);
    expect((error as SonarApiError).status).toBe(429);
    expect(sonar.calls).toHaveLength(3);
  });

  it('waits minIntervalMs between requests with the real clock and sleep', async () => {
    const { api } = client([reply('gate-ok.json'), reply('gate-ok.json')], {
      sleep: undefined,
      now: undefined,
      minIntervalMs: 20,
    });
    const started = Date.now();
    await api.prGateStatus(PROJECT, 5);
    await api.prGateStatus(PROJECT, 5);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });
});

describe('prGateStatus', () => {
  it.each([
    ['gate-ok.json', 200, 'OK'],
    ['gate-error.json', 200, 'ERROR'],
    ['gate-none.json', 200, 'NONE'],
    ['gate-not-found.json', 404, 'PENDING'],
  ] as const)('reads %s as %s', async (name, status, expected) => {
    const { api, sonar } = client([reply(name, status)]);
    expect(await api.prGateStatus('vikram-choudhary03_night-court', 5)).toBe(expected);
    expect(sonar.calls[0]?.url.pathname).toBe('/api/qualitygates/project_status');
    expect(Object.fromEntries(sonar.calls[0]?.url.searchParams ?? [])).toEqual({
      projectKey: 'vikram-choudhary03_night-court',
      pullRequest: '5',
    });
  });

  it('treats the legacy WARN status as not passing', async () => {
    const { api } = client([{ body: '{"projectStatus":{"status":"WARN"}}' }]);
    expect(await api.prGateStatus(PROJECT, 5)).toBe('ERROR');
  });

  it('is never cached, so it can be polled', async () => {
    const { api, sonar } = client([reply('gate-not-found.json', 404), reply('gate-ok.json')]);
    expect(await api.prGateStatus(PROJECT, 5)).toBe('PENDING');
    expect(await api.prGateStatus(PROJECT, 5)).toBe('OK');
    expect(sonar.calls).toHaveLength(2);
  });

  it('surfaces other errors with Sonar messages', async () => {
    const body = '{"errors":[{"msg":"Insufficient privileges"}]}';
    const { api } = client([{ status: 403, body }]);
    const error = await api.prGateStatus(PROJECT, 5).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SonarApiError);
    expect((error as SonarApiError).sonarMessages).toEqual(['Insufficient privileges']);
    expect((error as Error).message).toContain('HTTP 403: Insufficient privileges');
  });

  it('rejects a bad PR number without calling Sonar', async () => {
    const { api, sonar } = client([]);
    await expect(api.prGateStatus(PROJECT, 0)).rejects.toThrow(RangeError);
    expect(sonar.calls).toHaveLength(0);
  });
});

describe('acceptIssue', () => {
  it('accepts an open issue, then comments', async () => {
    const { api, sonar } = client([
      reply('issue-open-authenticated.json'),
      reply('do-transition-accept.json'),
      reply('add-comment.json'),
    ]);
    expect(await api.acceptIssue(ISSUE, `  ${COMMENT}\n`)).toEqual({
      issueKey: ISSUE,
      transitioned: true,
      commented: true,
    });

    const [lookup, transition, comment] = sonar.calls;
    expect(lookup?.url.searchParams.get('issues')).toBe(ISSUE);
    expect(lookup?.url.searchParams.get('additionalFields')).toBe('comments,transitions');
    expect(transition?.method).toBe('POST');
    expect(transition?.url.pathname).toBe('/api/issues/do_transition');
    expect(Object.fromEntries(transition?.form ?? [])).toEqual({
      issue: ISSUE,
      transition: 'accept',
    });
    expect(transition?.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(comment?.url.pathname).toBe('/api/issues/add_comment');
    expect(Object.fromEntries(comment?.form ?? [])).toEqual({ issue: ISSUE, text: COMMENT });
  });

  it('is a no-op when re-run after it already finished', async () => {
    const { api, sonar } = client([reply('issue-accepted-with-comment.json')]);
    expect(await api.acceptIssue(ISSUE, COMMENT)).toEqual({
      issueKey: ISSUE,
      transitioned: false,
      commented: false,
    });
    expect(sonar.calls).toHaveLength(1);
  });

  it('only adds the comment when a crash happened after the transition', async () => {
    const { api, sonar } = client([
      reply('issue-accepted-no-comment.json'),
      reply('add-comment.json'),
    ]);
    expect(await api.acceptIssue(ISSUE, COMMENT)).toMatchObject({
      transitioned: false,
      commented: true,
    });
    expect(sonar.calls.map((c) => c.url.pathname)).toEqual([
      '/api/issues/search',
      '/api/issues/add_comment',
    ]);
  });

  it('never reads the issue state from the cache', async () => {
    const { api, sonar } = client([
      reply('issue-accepted-with-comment.json'),
      reply('issue-accepted-with-comment.json'),
    ]);
    await api.acceptIssue(ISSUE, COMMENT);
    await api.acceptIssue(ISSUE, COMMENT);
    expect(sonar.calls).toHaveLength(2);
  });

  it('retries a POST on 429 but not on 5xx', async () => {
    const limited = client([
      reply('issue-accepted-no-comment.json'),
      { status: 429, body: fixture('rate-limited.json') },
      reply('add-comment.json'),
    ]);
    expect(await limited.api.acceptIssue(ISSUE, COMMENT)).toMatchObject({ commented: true });
    expect(limited.sonar.calls).toHaveLength(3);

    const broken = client([reply('issue-accepted-no-comment.json'), { status: 502, body: '{}' }]);
    await expect(broken.api.acceptIssue(ISSUE, COMMENT)).rejects.toThrow(
      'POST api/issues/add_comment failed after 1 attempt(s): HTTP 502',
    );
    expect(broken.sonar.remaining()).toBe(0);
  });

  it('refuses an issue that offers no accept transition', async () => {
    const issue = JSON.parse(fixture('issue-open-authenticated.json')) as {
      issues: { transitions: string[] }[];
    };
    issue.issues.forEach((i) => (i.transitions = []));
    const { api, sonar } = client([{ body: JSON.stringify(issue) }]);
    await expect(api.acceptIssue(ISSUE, COMMENT)).rejects.toThrow(/offers no 'accept' transition/);
    expect(sonar.calls).toHaveLength(1);
  });

  it('fails when the issue does not exist', async () => {
    const { api } = client([{ body: JSON.stringify({ paging: pagingOf(1, 0), issues: [] }) }]);
    await expect(api.acceptIssue('missing', COMMENT)).rejects.toThrow(
      'Sonar issue missing not found',
    );
  });

  it('needs a token and a comment before calling Sonar', async () => {
    vi.stubEnv('SONAR_TOKEN', '');
    const anonymous = client([], { token: undefined });
    await expect(anonymous.api.acceptIssue(ISSUE, COMMENT)).rejects.toThrow(/SONAR_TOKEN/);

    const { api, sonar } = client([]);
    await expect(api.acceptIssue(ISSUE, '   ')).rejects.toThrow(/non-empty comment/);
    expect(sonar.calls).toHaveLength(0);
    expect(anonymous.sonar.calls).toHaveLength(0);
  });
});

describe('token handling', () => {
  it('reads SONAR_TOKEN from the environment and never reports it', async () => {
    vi.stubEnv('SONAR_TOKEN', TEST_TOKEN);
    const { api, sonar } = client([reply('rate-limited.json', 401)], { token: undefined });
    const error = await api.prGateStatus(PROJECT, 5).catch((e: unknown) => e);

    expect(sonar.calls[0]?.headers.Authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(String(error)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(error)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(events)).not.toContain(TEST_TOKEN);
  });

  it('sends no Authorization header without a token', async () => {
    vi.stubEnv('SONAR_TOKEN', '');
    const { api, sonar } = client([reply('gate-ok.json')], { token: undefined });
    await api.prGateStatus(PROJECT, 5);
    expect(sonar.calls[0]?.headers.Authorization).toBeUndefined();
  });
});

describe('issueToCase', () => {
  const issue = SonarIssueSchema.parse({
    key: 'AX:odd/key',
    rule: 'python:S4790',
    component: PROJECT,
    impacts: [{ softwareQuality: 'SECURITY', severity: 'BLOCKER' }],
  });

  it('keeps project-level issues and makes a path-safe id', () => {
    const mapped = issueToCase(issue, PROJECT);
    expect(mapped).toEqual({
      ok: true,
      case: {
        id: 'case-AX_odd_key',
        sonarIssueKey: 'AX:odd/key',
        rule: 'python:S4790',
        severity: 'BLOCKER',
        file: PROJECT,
        message: '',
        tags: [],
        status: 'open',
      },
    });
  });

  it('derives ids and paths deterministically', () => {
    expect(caseIdFor(ISSUE)).toBe(caseIdFor(ISSUE));
    expect(componentPath(`${PROJECT}:a/b.py`, PROJECT)).toBe('a/b.py');
    expect(componentPath(`${PROJECT}:`, PROJECT)).toBe(`${PROJECT}:`);
  });
});

describe('acceptIssue project guard', () => {
  const found = (issue: Record<string, unknown>): Reply => ({
    body: JSON.stringify({
      paging: { pageIndex: 1, pageSize: 100, total: 1 },
      issues: [{ key: ISSUE, rule: 'x:S1', message: 'm', issueStatus: 'ACCEPTED', ...issue }],
    }),
  });

  it.each([
    ['project field', { project: 'other', component: `${PROJECT}:a.py` }],
    ['component prefix', { component: 'other:a.py' }],
  ])('refuses an issue of another project (%s) without writing', async (_name, issue) => {
    const { api, sonar } = client([found(issue)], { token: TEST_TOKEN });
    await expect(api.acceptIssue(ISSUE, COMMENT, { projectKey: PROJECT })).rejects.toThrow(
      'not in project',
    );
    expect(sonar.calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('allows an issue of the configured project', async () => {
    const envelope = found({ component: `${PROJECT}:a.py` }) as { body: string };
    const added = JSON.parse(envelope.body) as { issues: unknown[] };
    const { api } = client([envelope, { body: JSON.stringify({ issue: added.issues[0] }) }], {
      token: TEST_TOKEN,
    });
    await expect(api.acceptIssue(ISSUE, COMMENT, { projectKey: PROJECT })).resolves.toMatchObject({
      transitioned: false,
      commented: true,
    });
  });
});

describe('listPrIssues', () => {
  it('pages through unresolved PR issues without caching', async () => {
    const { api, sonar } = client([
      reply('issues-search-page1.json'),
      reply('issues-search-page2.json'),
    ]);
    const issues = await api.listPrIssues(PROJECT, 7);

    expect(issues).toHaveLength(3);
    expect(issues.at(-1)).toEqual({
      key: 'AaKYj7U8f69cmf-_Z1yn',
      rule: 'githubactions:S8541',
      severity: 'MEDIUM',
      file: '.github/workflows/release.yml',
      line: 32,
      message: expect.stringContaining('--no-build'),
    });
    const [first, second] = sonar.calls;
    expect(first?.url.searchParams.get('pullRequest')).toBe('7');
    expect(first?.url.searchParams.get('resolved')).toBe('false');
    expect(first?.url.searchParams.get('componentKeys')).toBe(PROJECT);
    expect(second?.url.searchParams.get('p')).toBe('2');
  });

  it('maps issues without impact or line', async () => {
    const body = JSON.stringify({
      paging: { pageIndex: 1, pageSize: 2, total: 1 },
      issues: [{ key: 'K1', rule: 'x:S1', component: `${PROJECT}:a.py`, message: 'm' }],
    });
    const { api } = client([{ body }]);
    expect(await api.listPrIssues(PROJECT, 1)).toEqual([
      { key: 'K1', rule: 'x:S1', severity: 'UNKNOWN', file: 'a.py', message: 'm' },
    ]);
  });

  it('rejects a bad PR number', async () => {
    const { api } = client([]);
    await expect(api.listPrIssues(PROJECT, 0)).rejects.toThrow(RangeError);
  });
});

describe('getRule', () => {
  const rule = (extra: Record<string, unknown>): Reply => ({
    body: JSON.stringify({ rule: { key: 'python:S4790', name: 'Weak hashing', ...extra } }),
  });

  it('asks for the rule in the organization and returns plain text', async () => {
    const { api, sonar } = client([
      rule({
        descriptionSections: [
          { content: '<p>MD5 is   <code>weak</code>.</p>' },
          { content: '<p>a &lt; b &amp;&amp; c</p>' },
        ],
      }),
    ]);
    expect(await api.getRule('python:S4790', 'my-org')).toEqual({
      key: 'python:S4790',
      name: 'Weak hashing',
      description: 'MD5 is weak .\na < b && c',
    });
    expect(sonar.calls[0]?.url.pathname).toBe('/api/rules/show');
    expect(sonar.calls[0]?.url.searchParams.get('organization')).toBe('my-org');
  });

  it.each([
    [{ htmlDesc: '<b>html</b>' }, 'html'],
    [{ mdDesc: 'markdown' }, 'markdown'],
    [{}, ''],
  ])('falls back across description fields %j', async (extra, expected) => {
    const { api } = client([rule(extra)]);
    expect((await api.getRule('python:S4790', 'o')).description).toBe(expected);
  });
});
