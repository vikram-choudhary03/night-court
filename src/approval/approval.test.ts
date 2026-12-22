import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Comment, GitHubClient, Issue } from '../github/client.js';
import { PrecedentMemory } from '../precedents/index.js';
import { approve, type ApproveDeps } from './approve.js';
import { ratifyApprovals, type RatifyDeps } from './ratify.js';
import { ACTION_LOGIN, approvalMarker, approvalsIn } from './records.js';

const PROJECT = 'owner_project';

const data = Buffer.from(
  JSON.stringify({ rule: 'python:S4790', reason: 'only a cache key', confidence: 0.9 }),
).toString('base64url');
const box = (n: number, mark: string): string =>
  `- [${mark}] #case-K${n} text <!-- nc:case=case-K${n} key=K${n} data=${data} -->`;
const docketBody = (...boxes: string[]): string =>
  [`<!-- night-court:docket v1 project=${PROJECT} date=2026-12-21 -->`, ...boxes].join('\n');

function fakeGitHub(over: Partial<Issue> = {}, comments: Comment[] = []) {
  const issue: Issue = {
    number: 5,
    title: 't',
    body: docketBody(box(1, 'x'), box(2, ' ')),
    author: 'owner',
    isPullRequest: false,
    ...over,
  };
  const permissions: Record<string, string> = { owner: 'admin', dev: 'write', passer: 'read' };
  const github: GitHubClient = {
    getIssue: () => Promise.resolve(issue),
    listIssuesBy: () => Promise.resolve([issue]),
    createIssue: () => Promise.reject(new Error('unused')),
    listComments: () => Promise.resolve([...comments]),
    createComment: (_n, body) => {
      comments.push({ body, author: ACTION_LOGIN });
      return Promise.resolve();
    },
    permissionOf: (login) => Promise.resolve(permissions[login] ?? 'none'),
  };
  return { github, issue, comments };
}

function setup(over: Partial<Issue> = {}, comments: Comment[] = []) {
  const fake = fakeGitHub(over, comments);
  const acceptIssue = vi.fn<ApproveDeps['sonar']['acceptIssue']>((issueKey) =>
    Promise.resolve({ issueKey, transitioned: true, commented: true }),
  );
  const deps: ApproveDeps = {
    github: fake.github,
    sonar: { acceptIssue },
    repo: 'owner/repo',
    docketAuthor: 'owner',
    sonarProject: PROJECT,
    botLogin: ACTION_LOGIN,
  };
  return { ...fake, acceptIssue, deps };
}

const event = (login = 'dev', type = 'User', action = 'edited') => ({
  action,
  issue: { number: 5 },
  sender: { login, type },
});

describe('approve', () => {
  it('accepts only the ticked boxes and replies once', async () => {
    const { deps, acceptIssue, comments } = setup();
    const first = await approve(event(), deps);
    expect(first).toEqual({ status: 'processed', approved: ['K1'], failed: [] });
    expect(acceptIssue).toHaveBeenCalledExactlyOnceWith(
      'K1',
      'Night Court ruled this SAFE (confidence 0.90): only a cache key\n\n' +
        'Approved by a maintainer on docket owner/repo#5.',
      { projectKey: PROJECT },
    );
    expect(comments[0]?.body).toContain(approvalMarker({ caseId: 'case-K1', sonarIssueKey: 'K1' }));
    expect(comments[0]?.body).toContain('npm run ratify -- --issue 5');

    expect(await approve(event(), deps)).toMatchObject({ status: 'ignored' });
    expect(acceptIssue).toHaveBeenCalledTimes(1);
    expect(comments).toHaveLength(1);
  });

  it.each(['passer', 'stranger'])('ignores an edit by %s, who cannot write', async (login) => {
    const { deps, acceptIssue, comments } = setup();
    expect(await approve(event(login), deps)).toEqual({
      status: 'ignored',
      reason: `${login} has no write access`,
    });
    expect(acceptIssue).not.toHaveBeenCalled();
    expect(comments).toEqual([]);
  });

  it.each([
    ['another action', event('dev', 'User', 'opened'), {}],
    ['a bot', event('dev', 'Bot'), {}],
    ['a pull request', event(), { isPullRequest: true }],
    ['another author', event(), { author: 'stranger' }],
    ['an ordinary issue', event(), { body: box(1, 'x') }],
    ['another project', event(), { body: docketBody(box(1, 'x')).replace(PROJECT, 'other') }],
    ['nothing ticked', event(), { body: docketBody(box(1, ' ')) }],
  ])('ignores %s', async (_name, payload, issue) => {
    const { deps, acceptIssue } = setup(issue);
    expect((await approve(payload, deps)).status).toBe('ignored');
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('does not believe approval markers written by other people', async () => {
    const forged = { body: '<!-- nc:approved case=case-K1 key=K1 -->', author: 'passer' };
    const { deps, acceptIssue } = setup({}, [forged]);
    await approve(event(), deps);
    expect(acceptIssue).toHaveBeenCalledTimes(1);
  });

  it('reports a failure without recording it, and does not repeat the same report', async () => {
    const { deps, acceptIssue, comments } = setup({ body: docketBody(box(1, 'x'), box(2, 'x')) });
    acceptIssue.mockImplementation((issueKey) =>
      issueKey === 'K2'
        ? Promise.reject(new Error('not in project <b>'))
        : Promise.resolve({ issueKey, transitioned: true, commented: true }),
    );
    expect(await approve(event(), deps)).toEqual({
      status: 'processed',
      approved: ['K1'],
      failed: ['K2'],
    });
    expect(comments[0]?.body).toContain('not in project &lt;b&gt;');
    expect(approvalsIn(comments, ACTION_LOGIN).map((a) => a.sonarIssueKey)).toEqual(['K1']);

    await approve(event(), deps);
    await approve(event(), deps);
    expect(comments).toHaveLength(2);
  });

  it('reports non-Error failures', async () => {
    const { deps, acceptIssue, comments } = setup();
    acceptIssue.mockRejectedValue('boom');
    await approve(event(), deps);
    expect(comments[0]?.body).toContain('boom');
    expect(comments[0]?.body).not.toContain('Accepted in SonarQube');
  });

  it('rejects a malformed event', async () => {
    await expect(approve({}, setup().deps)).rejects.toThrow();
  });
});

describe('ratifyApprovals', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const recorded = (n: number, author = ACTION_LOGIN): Comment => ({
    body: approvalMarker({ caseId: `case-K${n}`, sonarIssueKey: `K${n}` }),
    author,
  });

  async function ratifier(comments: Comment[], over: Partial<Issue> = {}) {
    dir = mkdtempSync(join(tmpdir(), 'nc-ratify-'));
    const memory = new PrecedentMemory({ storePath: join(dir, 'precedents.json') });
    await memory.record(
      {
        caseId: 'case-K1',
        verdict: 'SAFE',
        pattern: 'md5-cache-key',
        confidence: 0.9,
        reasoning: 'only a cache key',
        citedPrecedents: [],
      },
      {
        id: 'case-K1',
        sonarIssueKey: 'K1',
        rule: 'python:S4790',
        severity: 'HIGH',
        file: 'a.py',
        message: 'weak hash',
        tags: [],
        status: 'open',
      },
    );
    const { github } = fakeGitHub(over, comments);
    const deps: RatifyDeps = {
      github,
      memory,
      docketAuthor: 'owner',
      sonarProject: PROJECT,
      botLogin: ACTION_LOGIN,
    };
    return { deps, memory };
  }

  it('ratifies the recorded approval once', async () => {
    const { deps, memory } = await ratifier([recorded(1)]);
    const first = await ratifyApprovals(deps);
    expect(first).toEqual([
      { issue: 5, caseId: 'case-K1', precedentId: 'P-1', status: 'ratified' },
    ]);
    expect((await ratifyApprovals(deps, 5))[0]?.status).toBe('already_ratified');
    expect((await memory.list())[0]?.status).toBe('ratified');
  });

  it('says when the local store has no precedent', async () => {
    const { deps } = await ratifier([recorded(2)]);
    expect(await ratifyApprovals(deps)).toEqual([
      { issue: 5, caseId: 'case-K2', precedentId: null, status: 'no_precedent' },
    ]);
  });

  it.each([
    ['a marker by someone else', [recorded(1, 'owner')], {}],
    ['a case that is not on the docket', [recorded(3)], {}],
    ['a docket by someone else', [recorded(1)], { author: 'stranger' }],
    ['an ordinary issue', [recorded(1)], { body: 'hello' }],
  ])('ignores %s', async (_name, comments, over) => {
    const { deps, memory } = await ratifier(comments, over);
    expect(await ratifyApprovals(deps)).toEqual([]);
    expect((await memory.list())[0]?.status).toBe('pending');
  });
});
