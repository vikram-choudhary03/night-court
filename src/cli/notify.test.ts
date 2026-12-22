import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sampleReport } from '../notify/testkit.js';
import type { Fetch } from '../notify/send.js';
import { notifyMain } from './notify.js';

const SLACK = 'https://hooks.slack.test/services/T000/B000/placeholder';
const DISCORD = 'https://discord.test/api/webhooks/000/placeholder';

let dir: string;
let reportPath: string;
let lines: string[];
let errors: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'notify-cli-'));
  reportPath = join(dir, 'report.json');
  await writeFile(reportPath, JSON.stringify(sampleReport()));
  lines = [];
  errors = [];
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function deps(env: Record<string, string | undefined>, fetchFn?: Fetch) {
  return {
    out: (text: string) => lines.push(text),
    err: (text: string) => errors.push(text),
    env,
    fetchFn,
  };
}

describe('notifyMain', () => {
  it('prints usage for --help', async () => {
    expect(await notifyMain(['--help'], deps({}))).toBe(0);
    expect(lines[0]).toContain('Usage: npm run notify');
  });

  it('rejects unknown flags with usage', async () => {
    expect(await notifyMain(['--bogus'], deps({}))).toBe(2);
    expect(errors[0]).toContain('Usage');
  });

  it('requires --report', async () => {
    expect(await notifyMain([], deps({}))).toBe(2);
    expect(errors[0]).toContain('--report is required');
  });

  it('rejects a non-https --issue-url', async () => {
    const args = ['--report', reportPath, '--issue-url', 'http://x.test/1'];
    expect(await notifyMain(args, deps({}))).toBe(2);
    expect(errors[0]).toContain('--issue-url must be an https URL');
  });

  it('says so when no webhook is configured', async () => {
    expect(await notifyMain(['--report', reportPath], deps({}))).toBe(0);
    expect(lines).toEqual(['No webhook configured; nothing to send.']);
  });

  it('prints both payloads on a dry run without sending or printing URLs', async () => {
    const env = { SLACK_WEBHOOK_URL: SLACK, DISCORD_WEBHOOK_URL: DISCORD };
    const fetchFn: Fetch = async () => {
      throw new Error('must not send');
    };
    const args = [
      '--report',
      reportPath,
      '--dry-run',
      '--issue-url',
      'https://github.com/o/r/issues/9',
    ];
    expect(await notifyMain(args, deps(env, fetchFn))).toBe(0);
    const text = lines.join('\n');
    expect(text).toContain('slack payload');
    expect(text).toContain('discord payload');
    expect(text).not.toContain(SLACK);
    expect(text).not.toContain(DISCORD);
  });

  it('returns 0 when the channel accepts the summary', async () => {
    const fetchFn: Fetch = async () => new Response(null, { status: 204 });
    const code = await notifyMain(
      ['--report', reportPath],
      deps({ SLACK_WEBHOOK_URL: SLACK }, fetchFn),
    );
    expect(code).toBe(0);
    expect(lines).toEqual(['slack: sent']);
  });

  it('returns 1 when a channel fails, without printing its URL', async () => {
    const fetchFn: Fetch = async () => new Response(null, { status: 500 });
    const code = await notifyMain(
      ['--report', reportPath],
      deps({ DISCORD_WEBHOOK_URL: DISCORD }, fetchFn),
    );
    expect(code).toBe(1);
    expect(lines).toEqual(['discord: failed (Discord webhook answered HTTP 500)']);
    expect(lines.join('')).not.toContain(DISCORD);
  });

  it('returns 1 for a malformed webhook variable, naming only the variable', async () => {
    const env = { SLACK_WEBHOOK_URL: 'http://hooks.test/secret' };
    expect(await notifyMain(['--report', reportPath], deps(env))).toBe(1);
    expect(errors.join('')).toContain('SLACK_WEBHOOK_URL must be an https URL');
    expect(errors.join('')).not.toContain('secret');
  });

  it('returns 1 when the report file is missing', async () => {
    expect(await notifyMain(['--report', join(dir, 'missing.json')], deps({}))).toBe(1);
    expect(errors).toHaveLength(1);
  });
});
