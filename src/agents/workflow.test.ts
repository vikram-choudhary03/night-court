import { rm } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { CaseFileSchema } from '../contracts/index.js';
import { createCourtAgents } from './court.js';
import { createRepoReader } from './repo.js';
import { CASE, INVESTIGATION, json, scripted, tempRepo } from './testkit.js';
import { forkExposure, isWorkflowPath, workflowContext } from './workflow.js';

const RELEASE = [
  'name: release', // 1
  'on:',
  '  push:',
  "    tags: ['*']",
  'permissions:', // 5
  '  contents: read',
  'env:',
  '  FORCE_COLOR: 1',
  'jobs:',
  '  build:', // 10
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '  publish:',
  "    if: github.repository == 'streamlink/streamlink'", // 15
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      id-token: write',
  '    env:',
  '      GH_TOKEN: ${{ secrets.RELEASE_TOKEN }}', // 20
  '    steps:',
  '      - name: Install',
  '        run: |',
  '          python -m pip install twine',
  '      - run: twine upload dist/*', // 25
  '',
].join('\n');

describe('workflowContext', () => {
  it('finds the flagged step, its job, and who can run it', () => {
    const facts = workflowContext(RELEASE, 24);
    expect(facts).toMatchObject({
      triggers: ['push'],
      permissions: 'contents: read',
      jobPermissions: { publish: 'id-token: write' },
      job: {
        id: 'publish',
        permissions: 'id-token: write',
        condition: "github.repository == 'streamlink/streamlink'",
        secrets: ['RELEASE_TOKEN'],
        env: ['FORCE_COLOR', 'GH_TOKEN=${{ secrets.RELEASE_TOKEN }}'],
      },
    });
    expect(facts?.on).toContain('tags:');
    expect(facts?.job?.step).toContain('pip install twine');
    expect(facts?.forkPullRequests).toContain('do not run it');
  });

  it('says when permissions are not set, and when the line is outside every job', () => {
    const facts = workflowContext('on: pull_request\njobs:\n  a:\n    steps: []\n', 1);
    expect(facts?.permissions).toContain('not set');
    expect(facts?.job).toBeUndefined();
    expect(facts?.forkPullRequests).toContain('no repository secrets');
  });

  it.each(['not: [valid', 'just: data'])('gives nothing for %j', (text) => {
    expect(workflowContext(text, 1)).toBeUndefined();
  });

  it.each([
    ['pull_request_target', 'with its secrets'],
    ['workflow_run', 'forked PR'],
    ['issue_comment', 'any GitHub user'],
    ['workflow_call', 'calling workflow'],
  ])('explains the exposure of %s', (trigger, expected) => {
    expect(forkExposure([trigger])).toContain(expected);
  });

  it('knows which paths are workflows', () => {
    expect(isWorkflowPath('.github/workflows/release.yml')).toBe(true);
    expect(isWorkflowPath('.github/dependabot.yml')).toBe(false);
    expect(isWorkflowPath('src/workflows/a.yml')).toBe(false);
  });
});

describe('investigator on a workflow case', () => {
  const path = '.github/workflows/release.yml';
  const issue = { ...CASE, rule: 'githubactions:S8541', file: path, line: 24 };

  it('puts the workflow facts in the case file', async () => {
    const root = await tempRepo({ [path]: RELEASE });
    try {
      const recorded = scripted({
        investigator: [json({ ...INVESTIGATION, callers: [], evidence: [] })],
      });
      const agents = createCourtAgents({
        repo: createRepoReader(root),
        log: recorded.log,
        createModel: recorded.factory,
      });
      const file = await agents.investigate(issue);

      expect(CaseFileSchema.parse(file)).toEqual(file);
      expect(file.codeContext).toBe('ci');
      expect(file.workflow?.job?.id).toBe('publish');
      expect(file.evidence.find((e) => e.id === 'workflow')?.summary).toContain('triggers push');
      // The investigator model sees them too.
      expect(recorded.prompts[0]).toContain('id-token: write');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
