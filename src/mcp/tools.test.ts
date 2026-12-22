import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createMockRunPorts, openRunPorts, runNight } from '../court/index.js';
import { PrecedentMemory } from '../precedents/index.js';
import { CaseStore } from '../store/index.js';
import { scrub, type McpDeps } from './context.js';
import { ALLOW_REAL_ENV } from './docket.js';
import { createMcpServer } from './server.js';

const PROJECT = 'owner_project';
/** Built at run time so that no file holds anything that looks like a token. */
const FAKE_TOKEN = ['fake', 'sonar', 'value'].join('-');

async function makeDirs() {
  const root = await mkdtemp(join(tmpdir(), 'nc-mcp-'));
  return {
    runsRoot: join(root, 'runs'),
    storeRoot: join(root, 'store'),
    mockRoot: join(root, 'mock'),
    precedentsPath: join(root, 'precedents', 'precedents.json'),
  };
}

type Dirs = Awaited<ReturnType<typeof makeDirs>>;

/** Ports of a "real" run that reaches nothing: the mock court over the real run's store. */
function fakeRealPorts(dirs: Dirs): NonNullable<McpDeps['openPorts']> {
  return async (manifest) => {
    if (manifest.mock) {
      return openRunPorts({ mockRoot: dirs.mockRoot, env: {} })(manifest);
    }
    const { ports } = await createMockRunPorts(join(dirs.storeRoot, '..', 'repo-of-real'));
    const precedents = new PrecedentMemory({ storePath: dirs.precedentsPath });
    return { ports: { ...ports, precedents }, storeRoot: dirs.storeRoot };
  };
}

/** One finished "real" run over the whole mock docket: MOCK1 is SAFE, MOCK2 fixed, MOCK3 hung. */
async function realNight(dirs: Dirs): Promise<string> {
  const result = await runNight({
    runsRoot: dirs.runsRoot,
    fresh: true,
    mock: false,
    open: fakeRealPorts(dirs),
  });
  return result.runId;
}

const ResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ text: z.string() })),
});

async function connect(deps: McpDeps) {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const mcp = createMcpServer(deps);
  await mcp.connect(server);
  const api = new Client({ name: 'test', version: '0' });
  await api.connect(client);
  return {
    api,
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = ResultSchema.parse(await api.callTool({ name, arguments: args }));
      const text = result.content[0]?.text ?? '';
      const data: unknown = result.isError || !text.startsWith('{') ? undefined : JSON.parse(text);
      return { error: result.isError === true, text, data };
    },
  };
}

async function setup(env: NodeJS.ProcessEnv = {}, over: Partial<McpDeps> = {}) {
  const dirs = await makeDirs();
  const acceptIssue = vi.fn<NonNullable<McpDeps['sonar']>['acceptIssue']>((issueKey) =>
    Promise.resolve({ issueKey, transitioned: true, commented: true }),
  );
  const client = await connect({
    env: { SONAR_TARGET_PROJECT: PROJECT, SONAR_TOKEN: FAKE_TOKEN, ...env },
    ...dirs,
    sonar: { acceptIssue },
    openPorts: fakeRealPorts(dirs),
    ...over,
  });
  return { ...client, dirs, acceptIssue };
}

const SAFE = 'case-MOCK1';
const FIXED = 'case-MOCK2';
const HUNG = 'case-MOCK3';

async function judged(env: NodeJS.ProcessEnv = {}) {
  const world = await setup(env);
  const runId = await realNight(world.dirs);
  return { ...world, runId };
}

const precedentsOf = (path: string) => new PrecedentMemory({ storePath: path }).findByCase(SAFE);

describe('tool list', () => {
  it('offers the five tools and says who may decide', async () => {
    const { api } = await setup();
    const { tools } = await api.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'approve_verdicts',
      'list_docket',
      'reject_verdict',
      'run_case',
      'show_case',
    ]);
    const approve = tools.find((t) => t.name === 'approve_verdicts');
    expect(approve?.description).toContain('explicitly told you');
    expect(approve?.inputSchema.required).toContain('confirm');
  });
});

describe('list_docket', () => {
  it('lists the latest run with verdicts and the pending decision', async () => {
    const { call, runId } = await judged();
    const { data } = await call('list_docket');
    expect(data).toMatchObject({
      runId,
      mock: false,
      cases: [
        { caseId: SAFE, outcome: 'safe', verdict: 'SAFE', decision: 'pending' },
        { caseId: FIXED, outcome: 'fixed' },
        { caseId: HUNG, outcome: 'needs_human' },
      ],
    });
  });

  it('says so when there is no run, or not that run', async () => {
    const { call } = await setup();
    expect(await call('list_docket')).toMatchObject({ error: true });
    expect((await call('list_docket', { run_id: 'court-nope' })).text).toContain('no run');
  });
});

describe('show_case', () => {
  it('returns the case with secrets removed', async () => {
    const { call, dirs, runId } = await judged();
    const store = new CaseStore({ rootDir: dirs.storeRoot });
    const stored = await store.loadCase(runId, SAFE);
    if (stored === undefined) throw new Error('no case');
    await store.saveCase(runId, { ...stored, message: `leaks ${FAKE_TOKEN} here\u202E` });

    const { data, text } = await call('show_case', { case_id: SAFE });
    expect(data).toMatchObject({ case: { id: SAFE, verdict: 'SAFE' } });
    expect(text).toContain('leaks [redacted] here');
    expect(text).not.toContain(FAKE_TOKEN);
    expect(text).not.toContain('\u202E');
  });

  it('refuses an unknown case', async () => {
    const { call } = await judged();
    expect((await call('show_case', { case_id: 'case-none' })).text).toContain('is not in run');
    expect(await call('show_case', { case_id: '../x' })).toMatchObject({ error: true });
  });
});

describe('approve_verdicts', () => {
  it('accepts a SAFE case in the configured project and ratifies it, repeatably', async () => {
    const { call, acceptIssue, dirs } = await judged();
    const { data } = await call('approve_verdicts', { case_ids: [SAFE, SAFE], confirm: true });
    expect(data).toMatchObject({
      project: PROJECT,
      results: [{ caseId: SAFE, accepted: true, precedent: 'ratified' }],
    });
    expect(acceptIssue).toHaveBeenCalledExactlyOnceWith(
      'MOCK1',
      expect.stringContaining('Night Court ruled this SAFE (confidence 0.90)'),
      { projectKey: PROJECT },
    );
    const again = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(again.data).toMatchObject({ results: [{ precedent: 'already_ratified' }] });
    expect((await precedentsOf(dirs.precedentsPath))[0]?.status).toBe('ratified');
    expect((await call('list_docket')).data).toMatchObject({
      cases: [{ decision: 'approved' }, {}, {}],
    });
  });

  it.each([undefined, false, 'true'])('needs confirm: true, not %s', async (confirm) => {
    const { call, acceptIssue } = await judged();
    const result = await call('approve_verdicts', { case_ids: [SAFE], confirm });
    expect(result.error).toBe(true);
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it.each([FIXED, HUNG, 'case-none'])('accepts nothing when %s is in the list', async (other) => {
    const { call, acceptIssue } = await judged();
    const result = await call('approve_verdicts', { case_ids: [SAFE, other], confirm: true });
    expect(result.error).toBe(true);
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('needs the stored ruling to say SAFE, whatever the event log says', async () => {
    const { call, acceptIssue, dirs, runId } = await judged();
    await rm(join(dirs.storeRoot, runId, 'cases', SAFE, 'ruling.json'));
    const result = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(result.text).toContain('was not ruled SAFE');
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('refuses without a configured project', async () => {
    const { call, acceptIssue } = await judged({ SONAR_TARGET_PROJECT: '' });
    const result = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(result.text).toContain('SONAR_TARGET_PROJECT');
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('refuses the verdicts of a mock run', async () => {
    const { call, acceptIssue } = await setup();
    await call('run_case', { case_id: SAFE });
    const result = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(result.text).toContain('mock run');
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('reports a Sonar failure without the token, and leaves the precedent pending', async () => {
    const { call, acceptIssue, dirs } = await judged();
    acceptIssue.mockRejectedValueOnce(new Error(`401 for ${FAKE_TOKEN}`));
    const result = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(result.data).toMatchObject({
      results: [{ accepted: false, error: '401 for [redacted]' }],
    });
    expect((await precedentsOf(dirs.precedentsPath))[0]?.status).toBe('pending');
  });

  it('uses the real Sonar client by default, which needs a token', async () => {
    const { call, dirs } = await setup({ SONAR_TOKEN: '' }, { sonar: undefined });
    await realNight(dirs);
    const { data } = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(data).toMatchObject({
      results: [{ accepted: false, error: expect.stringContaining('SONAR_TOKEN') }],
    });
  });
});

describe('reject_verdict', () => {
  const reject = { case_id: SAFE, reason: 'the hash protects a password' };

  it('overrules the precedent, never touches Sonar, and blocks approval', async () => {
    const { call, acceptIssue, dirs } = await judged();
    expect((await call('reject_verdict', reject)).data).toMatchObject({ status: 'rejected' });
    expect((await call('reject_verdict', reject)).data).toMatchObject({
      status: 'already_rejected',
    });
    const precedents = await precedentsOf(dirs.precedentsPath);
    expect(precedents.map((p) => [p.verdict, p.status])).toEqual([
      ['SAFE', 'overruled'],
      ['UNSURE', 'pending'],
    ]);
    const approval = await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect(approval.text).toContain('rejected by the user');
    expect(acceptIssue).not.toHaveBeenCalled();
  });

  it('refuses an approved case and a case that is not SAFE', async () => {
    const { call } = await judged();
    await call('approve_verdicts', { case_ids: [SAFE], confirm: true });
    expect((await call('reject_verdict', reject)).text).toContain('already approved');
    expect(await call('reject_verdict', { ...reject, case_id: FIXED })).toMatchObject({
      error: true,
    });
  });

  it('refuses when this machine holds no precedent for the ruling', async () => {
    const { call, dirs } = await judged();
    await writeFile(dirs.precedentsPath, '');
    await rm(join(dirs.precedentsPath, '..'), { recursive: true });
    expect((await call('reject_verdict', reject)).text).toContain('no precedent');
  });
});

describe('run_case', () => {
  it('defaults to a mock run of one case', async () => {
    const { call } = await setup();
    const { data } = await call('run_case');
    expect(data).toMatchObject({
      mode: 'mock',
      mock: true,
      result: 'finished',
      cases: [{ caseId: SAFE }],
    });
  });

  it('hears the case asked for', async () => {
    const { call } = await setup();
    const { data } = await call('run_case', { case_id: 'MOCK3' });
    expect(data).toMatchObject({ cases: [{ caseId: HUNG }] });
  });

  it('needs both the environment switch and confirm for a real run', async () => {
    const off = await setup();
    expect((await off.call('run_case', { mode: 'real', confirm: true })).text).toContain(
      ALLOW_REAL_ENV,
    );
    const on = await setup({ [ALLOW_REAL_ENV]: 'true' });
    expect((await on.call('run_case', { mode: 'real' })).text).toContain('confirm: true');
    const { data } = await on.call('run_case', { mode: 'real', confirm: true });
    expect(data).toMatchObject({ mode: 'real', mock: false, resumed: false });
  });

  it('resumes an unfinished real run instead of orphaning it', async () => {
    const world = await setup({ [ALLOW_REAL_ENV]: 'true' });
    const runId = 'court-unfinished';
    await realNight(world.dirs);
    await writeFile(
      join(world.dirs.runsRoot, 'court-latest.json'),
      JSON.stringify({ runId, mock: false, limit: 1, createdAt: '2026-12-22T00:00:00Z' }),
    );
    const args = { mode: 'real', confirm: true };
    const picked = await world.call('run_case', { ...args, case_id: SAFE });
    expect(picked.text).toContain('unfinished');
    expect((await world.call('run_case')).text).toContain('unfinished');
    expect((await world.call('run_case', args)).data).toMatchObject({ runId, resumed: true });
  });
});

describe('scrub', () => {
  it('cleans every string and keeps other values', () => {
    const env = { GITHUB_TOKEN: FAKE_TOKEN, HOME: '/home/someone' };
    expect(scrub({ a: [`x ${FAKE_TOKEN}`, 1, null, true], b: '/home/someone' }, env)).toEqual({
      a: ['x [redacted]', 1, null, true],
      b: '/home/someone',
    });
  });
});
