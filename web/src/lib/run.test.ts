import { dirname } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_EVENTS_PATH } from '../../../src/tui/source.js';
import { getRun, loadRun, safeDocketUrl } from './run';

const ENV = ['NC_RUN_DIR', 'NC_STORE', 'NC_REPO', 'NC_SONAR_PROJECT', 'NC_DOCKET_URL'] as const;

function clearEnv(): void {
  for (const name of ENV) vi.stubEnv(name, '');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('safeDocketUrl', () => {
  it('only lets an https github.com URL through', () => {
    expect(safeDocketUrl('https://github.com/o/r/issues/12')).toBe(
      'https://github.com/o/r/issues/12',
    );
    expect(safeDocketUrl(undefined)).toBeUndefined();
    expect(safeDocketUrl('http://github.com/o/r/issues/12')).toBeUndefined();
    expect(safeDocketUrl('https://evil.example/o/r/issues/12')).toBeUndefined();
    expect(safeDocketUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeDocketUrl('not a url')).toBeUndefined();
  });
});

describe('loadRun', () => {
  it('shows the committed sample run when no run directory is set', async () => {
    clearEnv();
    vi.stubEnv('NC_RUN_DIR', '   ');
    const run = await loadRun();
    expect(run.sample).toBe(true);
    expect(run.view.cases.length).toBeGreaterThan(0);
    expect(run.report.headline).toBeDefined();
    expect(run.docketHref).toMatch(/^https:\/\/github\.com\//);
  });

  it('reads a run directory and the link settings from the environment', async () => {
    clearEnv();
    vi.stubEnv('NC_RUN_DIR', dirname(FIXTURE_EVENTS_PATH));
    vi.stubEnv('NC_STORE', dirname(FIXTURE_EVENTS_PATH));
    vi.stubEnv('NC_REPO', ' someone/streamlink ');
    vi.stubEnv('NC_SONAR_PROJECT', 'someone_streamlink');
    vi.stubEnv('NC_DOCKET_URL', 'https://github.com/someone/streamlink/issues/7');
    const run = await loadRun();
    expect(run.sample).toBe(false);
    expect(run.links).toMatchObject({
      repo: 'someone/streamlink',
      sonarProject: 'someone_streamlink',
      docketIssue: 7,
    });
    expect(run.docketHref).toBe('https://github.com/someone/streamlink/issues/7');
  });

  it('falls back to the configured docket link when the given URL is unsafe', async () => {
    clearEnv();
    vi.stubEnv('NC_REPO', 'someone/streamlink');
    vi.stubEnv('NC_DOCKET_URL', 'http://example.test/issues/9');
    const run = await loadRun();
    expect(run.links.docketIssue).toBe(9);
    expect(run.docketHref).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/9$/);
  });

  it('ignores a docket URL with no issue number', async () => {
    clearEnv();
    vi.stubEnv('NC_DOCKET_URL', 'https://github.com/someone/streamlink');
    const run = await loadRun();
    expect(run.links.docketIssue).toBeUndefined();
  });
});

describe('getRun', () => {
  it('loads once and shares the result', async () => {
    clearEnv();
    const first = getRun();
    expect(getRun()).toBe(first);
    expect((await first).sample).toBe(true);
  });
});
