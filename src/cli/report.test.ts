import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportMain, REPORT_USAGE } from './report.js';

let dir: string;
let out: string[];
let err: string[];
const run = (args: string[]) =>
  reportMain(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
const report = async (date: string): Promise<unknown> =>
  JSON.parse(await readFile(join(dir, 'site', date, 'report.json'), 'utf8'));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'report-cli-'));
  out = [];
  err = [];
  vi.stubEnv('NIGHT_COURT_RUNS_DIR', join(dir, 'runs'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('npm run report', () => {
  it('writes the sample docket and the site index', async () => {
    const site = join(dir, 'site');
    expect(await run(['--fixture', '--out', site, '--docket-issue', '4'])).toBe(0);
    expect(await report('2026-12-22')).toMatchObject({
      sample: true,
      docketUrl: 'https://github.com/vikram-choudhary03/night-court/issues/4',
    });
    expect(await readFile(join(site, 'index.html'), 'utf8')).toContain('2026-12-22');
  });

  it('reports the latest real run, with precedents', async () => {
    const runDir = join(dir, 'runs', '2026-12-20', 'run-y');
    await mkdir(runDir, { recursive: true });
    const line = {
      ts: '2026-12-20T10:00:00Z',
      runId: 'run-y',
      agent: 'system',
      type: 'run.started',
      summary: 'go',
    };
    await writeFile(join(runDir, 'events.jsonl'), `${JSON.stringify(line)}\n`);
    const precedents = join(dir, 'precedents.json');
    await writeFile(precedents, '[]');
    const site = join(dir, 'site');
    const args = ['--out', site, '--store', join(dir, 'store'), '--precedents', precedents];
    expect(await run(args)).toBe(0);
    expect(await report('2026-12-20')).toMatchObject({ sample: false, runId: 'run-y' });
  });

  it('falls back to the sample only when asked', async () => {
    const site = join(dir, 'site');
    expect(await run(['--out', site])).toBe(1);
    expect(err[0]).toContain('no run found');
    expect(await run(['--out', site, '--fallback-fixture'])).toBe(0);
  });

  it('explains itself', async () => {
    expect(await run(['--help'])).toBe(0);
    expect(out).toEqual([REPORT_USAGE]);
    expect(await run(['--nope'])).toBe(2);
    expect(await run(['--fixture', '--out', join(dir, 'site'), '--repo', 'bad'])).toBe(1);
  });
});
