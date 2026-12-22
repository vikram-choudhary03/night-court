import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { notifyAll, readReport } from './notify.js';
import type { Fetch } from './send.js';
import { sampleReport } from './testkit.js';

const SLACK = 'https://hooks.slack.test/services/T000/B000/placeholder';
const DISCORD = 'https://discord.test/api/webhooks/000/placeholder';

function recorder(status: (url: string) => number): {
  fetchFn: Fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const fetchFn: Fetch = async (url) => {
    urls.push(url);
    return new Response(null, { status: status(url) });
  };
  return { fetchFn, urls };
}

describe('notifyAll', () => {
  it('sends to both configured channels', async () => {
    const { fetchFn, urls } = recorder(() => 200);
    const outcomes = await notifyAll(sampleReport(), {
      channels: { slack: SLACK, discord: DISCORD },
      fetchFn,
    });
    expect(outcomes).toEqual([
      { channel: 'slack', status: 'sent' },
      { channel: 'discord', status: 'sent' },
    ]);
    expect(urls).toEqual([SLACK, DISCORD]);
  });

  it('skips unset channels', async () => {
    const { fetchFn, urls } = recorder(() => 200);
    expect(await notifyAll(sampleReport(), { channels: {}, fetchFn })).toEqual([]);
    expect(urls).toEqual([]);
  });

  it('builds payloads without sending on a dry run', async () => {
    const { fetchFn, urls } = recorder(() => 200);
    const outcomes = await notifyAll(sampleReport(), {
      channels: { slack: SLACK },
      dryRun: true,
      fetchFn,
    });
    expect(urls).toEqual([]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ channel: 'slack', status: 'dry-run' });
  });

  it('carries the issue link into the payload', async () => {
    const outcomes = await notifyAll(sampleReport(), {
      channels: { discord: DISCORD },
      issueUrl: 'https://github.com/o/r/issues/9',
      dryRun: true,
    });
    expect(JSON.stringify(outcomes)).toContain('https://github.com/o/r/issues/9');
  });

  it('keeps sending to the other channel when one fails', async () => {
    const { fetchFn } = recorder((url) => (url === SLACK ? 500 : 200));
    const outcomes = await notifyAll(sampleReport(), {
      channels: { slack: SLACK, discord: DISCORD },
      fetchFn,
    });
    expect(outcomes).toEqual([
      { channel: 'slack', status: 'failed', error: 'Slack webhook answered HTTP 500' },
      { channel: 'discord', status: 'sent' },
    ]);
  });
});

describe('readReport', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'notify-report-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads and validates a report.json', async () => {
    const path = join(dir, 'report.json');
    await writeFile(path, JSON.stringify(sampleReport()));
    expect(await readReport(path)).toEqual(sampleReport());
  });

  it('rejects a file that is not a valid report', async () => {
    const path = join(dir, 'report.json');
    await writeFile(path, JSON.stringify({ schemaVersion: 2 }));
    await expect(readReport(path)).rejects.toThrow();
  });
});
