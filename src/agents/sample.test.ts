import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FetchLike } from '../sonar/index.js';
import { pickCase, runSampleCase } from './sample.js';
import { CASE, tempRepo } from './testkit.js';

let root: string;
let work: string;
beforeAll(async () => {
  root = await tempRepo();
  work = await mkdtemp(join(tmpdir(), 'nc-sample-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

const fetch: FetchLike = (url) => {
  const body = url.includes('api/rules/show')
    ? { rule: { key: 'python:S4790', name: 'Weak hashing' } }
    : {
        paging: { pageIndex: 1, pageSize: 100, total: 1 },
        issues: [
          {
            key: 'AZ1',
            rule: 'python:S4790',
            component: 'proj:src/cache.py',
            project: 'proj',
            line: 4,
            impacts: [{ softwareQuality: 'SECURITY', severity: 'HIGH' }],
          },
        ],
      };
  return Promise.resolve(
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
  );
};

describe('runSampleCase', () => {
  it('runs all four agents on the mock provider and writes a labelled transcript', async () => {
    const out = join(work, 'docs', 'sample-case.md');
    const result = await runSampleCase({
      env: { MODEL_PROVIDER: 'mock', TARGET_REPO_DIR: root, SAMPLE_OUT: out },
      fetch,
      minIntervalMs: 0,
      runsRoot: join(work, 'runs'),
    });
    expect(result).toMatchObject({ outFile: out, ruling: { verdict: 'UNSURE' } });
    const markdown = await readFile(out, 'utf8');
    expect(markdown).toContain('MOCK RUN');
    expect(markdown).toContain('hashlib.md5');
    for (const agent of ['investigator', 'prosecutor', 'defender', 'judge']) {
      expect(markdown).toContain(`- ${agent} \`step.completed\``);
    }
    expect(markdown).toContain('mock-judge');
  });

  it('names the missing variable', async () => {
    await expect(runSampleCase({ env: {} })).rejects.toThrow('TARGET_REPO_DIR');
  });

  it('picks the wanted issue, else a source file', () => {
    const test = { ...CASE, sonarIssueKey: 'T', file: 'tests/a.py' };
    expect(pickCase([test, CASE]).sonarIssueKey).toBe('AZ1');
    expect(pickCase([test]).sonarIssueKey).toBe('T');
    expect(pickCase([test, CASE], 'T').sonarIssueKey).toBe('T');
    expect(() => pickCase([], 'T')).toThrow('issue T not found');
    expect(() => pickCase([])).toThrow('no open security issue');
  });
});
