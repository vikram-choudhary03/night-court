import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACTION_LOGIN, approvalMarker } from '../approval/records.js';
import type { Comment, GitHubClient, Issue } from '../github/client.js';
import type { PrecedentMemory } from '../precedents/index.js';
import { generateReport, loadFixtureInputs } from '../reporter/index.js';
import { approveMain } from './approve.js';
import { settings } from './docket-env.js';
import { docketMain } from './docket.js';
import { ratifyMain } from './ratify.js';

let dir: string;
let reportPath: string;
const issues: Issue[] = [];
const comments: Comment[] = [];
const lines: string[] = [];

const github: GitHubClient = {
  getIssue: () => Promise.resolve(issues[0] as Issue),
  listIssuesBy: () => Promise.resolve([...issues]),
  createIssue: (title, body) => {
    const issue = { number: 1, title, body, author: 'owner', isPullRequest: false };
    issues.push(issue);
    return Promise.resolve(issue);
  },
  listComments: () => Promise.resolve([...comments]),
  createComment: (_n, body) => {
    comments.push({ body, author: ACTION_LOGIN });
    return Promise.resolve();
  },
  permissionOf: () => Promise.resolve('admin'),
};

const deps = {
  github,
  env: { GITHUB_REPOSITORY: 'owner/repo' },
  out: (text: string) => void lines.push(text),
  err: (text: string) => void lines.push(text),
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'nc-docket-'));
  await generateReport(await loadFixtureInputs(), join(dir, 'site'), { sample: true });
  reportPath = join(dir, 'site', 'report.json');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  lines.length = 0;
});

describe('docket commands, in order', () => {
  it('refuses sample data and a missing report', async () => {
    expect(await docketMain(['--report', reportPath], deps)).toBe(1);
    expect(await docketMain([], deps)).toBe(1);
    expect(issues).toEqual([]);
  });

  it('opens the docket once', async () => {
    const args = ['--report', reportPath, '--allow-sample'];
    expect(await docketMain(args, deps)).toBe(0);
    expect(await docketMain(args, deps)).toBe(0);
    // The list may not show a new issue yet: the receipt beside the report still stops a second one.
    const hidden = { ...github, listIssuesBy: () => Promise.resolve([]) };
    expect(await docketMain(args, { ...deps, github: hidden })).toBe(0);
    expect(lines).toEqual([
      'Opened owner/repo#1',
      'Already open: owner/repo#1',
      'Already open: owner/repo#1',
    ]);
    expect(issues).toHaveLength(1);

    writeFileSync(join(dir, 'site', 'docket-issue.json'), '{');
    expect(await docketMain(args, deps)).toBe(1);
    rmSync(join(dir, 'site', 'docket-issue.json'));
    lines.length = 3;
  });

  it('approves ticked boxes from the event file', async () => {
    const eventPath = join(dir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: 'edited',
        issue: { number: 1 },
        sender: { login: 'owner', type: 'User' },
      }),
    );
    const env = { ...deps.env, GITHUB_EVENT_PATH: eventPath };
    const acceptIssue = vi.fn((issueKey: string) =>
      Promise.resolve({ issueKey, transitioned: true, commented: true }),
    );
    const run = () => approveMain({ ...deps, env, sonar: { acceptIssue } });

    expect(await run()).toBe(0);
    expect(lines.at(-1)).toBe('Nothing to do: no newly ticked box');

    const issue = issues[0] as Issue;
    issue.body = issue.body.replace('- [ ]', '- [x]');
    acceptIssue.mockRejectedValueOnce(new Error('down'));
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    expect(lines.at(-1)).toBe('Approved 1, failed 0');

    expect(await approveMain({ ...deps, sonar: { acceptIssue } })).toBe(1);
    expect(lines.at(-1)).toBe('GITHUB_EVENT_PATH is not set');
  });

  it('ratifies what was approved', async () => {
    const memory: Pick<PrecedentMemory, 'findByCase' | 'ratify'> = {
      findByCase: () => Promise.resolve([]),
      ratify: () => Promise.reject(new Error('unused')),
    };
    expect(await ratifyMain(['--issue', '1'], { ...deps, memory })).toBe(1);
    expect(lines.at(-1)).toContain('no_precedent');
    expect(await ratifyMain(['--issue', 'x'], deps)).toBe(1);

    comments.length = 0;
    const store = join(dir, 'precedents.json');
    expect(await ratifyMain(['--store', store], deps)).toBe(0);
    expect(lines.at(-1)).toBe('No recorded approvals.');
    expect(approvalMarker({ caseId: 'c', sonarIssueKey: 'k' })).toContain('key=k');
  });

  it('defaults the settings', () => {
    const s = settings({}, { env: {} });
    expect(s).toMatchObject({
      repo: 'vikram-choudhary03/night-court',
      author: 'vikram-choudhary03',
      sonarProject: 'vikram-choudhary03_streamlink',
      botLogin: ACTION_LOGIN,
    });
  });
});
