import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CourtEventInput } from '../log/index.js';
import { createRealRunPorts } from './realPorts.js';

const env: NodeJS.ProcessEnv = {
  MODEL_PROVIDER: 'openai-compatible',
  MODEL_BASE_URL: 'http://127.0.0.1:9/v1',
  MODEL_API_KEY: 'placeholder',
  MODEL_FAST: 'fast',
  MODEL_STRONG: 'strong',
  SONAR_TOKEN: 'placeholder',
  SONAR_ORG: 'org',
  SONAR_TARGET_PROJECT: 'org_project',
  TARGET_REPO_DIR: tmpdir(),
  TARGET_GH_REPO: 'owner/name',
};

async function build(overrides: NodeJS.ProcessEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nc-real-'));
  const urls: string[] = [];
  const built = createRealRunPorts({
    runId: 'r1',
    env: { ...env, ...overrides },
    storeRoot: join(root, 'store'),
    precedentsPath: join(root, 'precedents.json'),
    minIntervalMs: 0,
    cacheRoot: false,
    fetch: (url) => {
      urls.push(String(url));
      return Promise.resolve(
        new Response(
          JSON.stringify({ paging: { pageIndex: 1, pageSize: 100, total: 0 }, issues: [] }),
          { status: 200 },
        ),
      );
    },
  });
  return { ...built, urls };
}

describe('real run ports', () => {
  it('asks SonarQube for the target project only', async () => {
    const { ports, urls, storeRoot } = await build({ FIX_BASE_BRANCH: 'main' });
    await expect(ports.docket()).resolves.toEqual([]);
    expect(urls[0]).toContain('componentKeys=org_project');
    expect(ports.verifier.projectKey).toBe('org_project');
    expect(storeRoot).toContain('store');
    const events: CourtEventInput[] = [];
    const agents = ports.createAgents(
      (e) => events.push(e),
      () => undefined,
    );
    expect(Object.keys(agents)).toEqual(['investigate', 'prosecute', 'defend', 'judge']);
  });

  it.each([
    ['MODEL_PROVIDER', 'mock'],
    ['MODEL_PROVIDER', undefined],
    ['TARGET_GH_REPO', 'no-slash'],
    ['SONAR_TOKEN', ''],
  ])('refuses %s=%s', async (name, value) => {
    await expect(build({ [name]: value })).rejects.toThrow(name);
  });
});
