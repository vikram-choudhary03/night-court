import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CourtEvent } from '../contracts/index.js';
import { escapeHtml, html } from './html.js';
import { duration } from './layout.js';
import { docketUrl, LinkConfigSchema, sonarIssueUrl } from './links.js';
import {
  generateReport,
  loadFixtureInputs,
  loadRunInputs,
  ReportSchema,
  writeSiteIndex,
  type ReportInputs,
} from './index.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reporter-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (name: string) => readFile(join(dir, name), 'utf8');

const event = (type: CourtEvent['type'], extra: Partial<CourtEvent> = {}): CourtEvent => ({
  ts: '2026-12-21T16:00:00.000Z',
  runId: 'run-x',
  agent: 'system',
  type,
  summary: '',
  ...extra,
});

const inputs = (events: CourtEvent[]): ReportInputs => ({ events, cases: [], precedents: [] });

describe('fixture run', () => {
  it('produces the expected report.json', async () => {
    const report = await generateReport(await loadFixtureInputs(), dir, { sample: true });
    expect(ReportSchema.parse(JSON.parse(await read('report.json')))).toEqual(report);
    expect(report.headline).toMatchObject({
      casesHeard: 5,
      fixesMerged: 2,
      ruledSafe: 2,
      hungJuries: 1,
      needsHuman: 0,
      costUsd: 1.36,
      restarts: 1,
      agentsMarkedSafe: 0,
    });
    expect(report.safeVerdicts[0]).toMatchObject({
      caseId: 'case-1',
      rule: 'python:S4790',
      confidence: 0.91,
      precedentId: 'P-1',
      sonarIssueKey: 'AZsample-issue-0001',
    });
    expect(report.fixed.map((f) => f.prNumber)).toEqual([41, 43]);
  });

  it('renders the pages as recorded', async () => {
    await generateReport(await loadFixtureInputs(), dir, { sample: true });
    expect(await read('index.html')).toMatchSnapshot('index');
    expect(await read('case/case-1.html')).toMatchSnapshot('case');
    expect(await read('precedents.html')).toMatchSnapshot('precedents');
  });

  it('writes pages with a language, a CSP, no scripts and only https or relative links', async () => {
    await generateReport(await loadFixtureInputs(), dir);
    const cases = (await readdir(join(dir, 'case'))).map((name) => `case/${name}`);
    for (const name of ['index.html', 'precedents.html', ...cases]) {
      const text = await read(name);
      expect(text).toContain('<html lang="en">');
      expect(text).toContain("default-src 'none'");
      expect(text).not.toContain('<script');
      expect(text).not.toContain('Sample data');
      for (const [, href] of text.matchAll(/href="([^"]*)"/g)) {
        expect(href).toMatch(/^(?:https:\/\/|(?:\.\.\/|case\/)?[\w-]+\.(?:html|css)$)/);
      }
    }
  });

  it('replaces an earlier render', async () => {
    await generateReport(await loadFixtureInputs(), dir);
    await generateReport(inputs([event('case.opened', { caseId: 'only' })]), dir);
    expect(await readdir(join(dir, 'case'))).toEqual(['only.html']);
  });
});

describe('untrusted input', () => {
  const attack = '<img src=x onerror=alert(1)>"\'';
  const token = 'ghp' + '_' + 'z'.repeat(36);

  it('is escaped and redacted everywhere', async () => {
    const events = [
      event('case.opened', {
        caseId: '../../evil',
        summary: `${attack} ${token}`,
        data: { rule: attack },
      }),
      event('ruling', { caseId: '../../evil', summary: token, data: { verdict: 'SAFE' } }),
    ];
    await generateReport(
      {
        events,
        cases: [],
        precedents: [
          {
            id: attack,
            ruleKey: 'r',
            pattern: 'other',
            summary: token,
            verdict: 'SAFE',
            status: 'pending',
            overrules: attack,
          },
        ],
      },
      dir,
    );
    const all = await Promise.all(
      ['index.html', 'precedents.html', 'report.json', 'case/unnamed-1.html'].map(read),
    );
    for (const text of all) expect(text).not.toContain(token);
    for (const text of [all[0], all[1], all[3]]) expect(text).not.toContain('<img');
  });

  it('escapes every interpolation once', () => {
    expect(html`<p>${['<', html`<b>${'&'}</b>`, false, null]}</p>`.toString()).toBe(
      '<p>&lt;<b>&amp;</b></p>',
    );
    expect(escapeHtml(`"'>`)).toBe('&quot;&#39;&gt;');
  });
});

describe('links', () => {
  it('rejects anything that is not a repository or issue key', () => {
    for (const repo of ['javascript:alert(1)', 'a/..', 'a/b/c']) {
      expect(LinkConfigSchema.safeParse({ repo }).success).toBe(false);
    }
    const config = LinkConfigSchema.parse({ docketIssue: 7 });
    expect(docketUrl(config)).toBe('https://github.com/vikram-choudhary03/night-court/issues/7');
    expect(sonarIssueUrl(config, 'a&b=c')).toBeNull();
  });
});

describe('events without a case store', () => {
  it('reports unfinished, failed and unsure cases as needing a human', async () => {
    const report = await generateReport(
      inputs([
        event('step.resumed', { caseId: 'a' }),
        event('ruling', { caseId: 'a', summary: 'bad', data: { verdict: 'EXPLOITABLE' } }),
        event('verify.failed', { caseId: 'a', summary: 'PR #9 is closed without merge' }),
        event('case.opened', { caseId: 'b', data: { confidence: 'high' } }),
        event('cost', { data: { model: 'm', inputTokens: 1, outputTokens: 2 } }),
        event('case.opened', { caseId: 'c', runId: 'another-run' }),
      ]),
      dir,
    );
    expect(report.headline).toMatchObject({ casesHeard: 2, costUsd: null, restarts: 1 });
    expect(report.needsHuman.map((c) => [c.caseId, c.rule, c.reasoning])).toEqual([
      ['a', 'unknown rule', 'PR #9 is closed without merge'],
      ['b', 'unknown rule', ''],
    ]);
    const page = await read('index.html');
    expect(page).toContain('0 fixes merged, 2 cases waiting for you.');
    expect(page).toContain('no paid usage reported');
    expect(page).toContain('On GitHub: decide 2 open cases →');
    expect(page).toContain('about <strong>30 min</strong> of security triage');
    expect(page).toContain('No precedents yet.');
    expect(await read('precedents.html')).toContain('No precedents yet.');
  });

  it('says so when nothing is waiting, and counts a pass from the event', async () => {
    const report = await generateReport(
      inputs([
        event('fix.pr_opened', { caseId: 'a', data: { prNumber: 3 } }),
        event('verify.passed', { caseId: 'a', data: { prNumber: 3 } }),
      ]),
      dir,
    );
    expect(report.fixed[0]?.prNumber).toBe(3);
    expect(await read('index.html')).toContain('1 fix merged. Nothing is waiting for you.');
  });

  it('refuses an empty run', async () => {
    await expect(generateReport(inputs([]), dir)).rejects.toThrow('no events');
    await expect(loadRunInputs({ runDir: dir })).rejects.toThrow('no court events');
  });

  it('reads a run directory', async () => {
    await writeFile(join(dir, 'events.jsonl'), `${JSON.stringify(event('run.started'))}\n`);
    const loaded = await loadRunInputs({ runDir: dir, storeRoot: join(dir, 'store') });
    expect(loaded).toMatchObject({ cases: [], precedents: [] });
    expect(loaded.events).toHaveLength(1);
  });
});

describe('site index', () => {
  it('lists dockets newest first', async () => {
    for (const day of ['2026-12-20', '2026-12-21']) {
      await generateReport(inputs([event('run.started')]), join(dir, day));
    }
    await writeSiteIndex(dir);
    const text = await read('index.html');
    expect(text.indexOf('2026-12-21')).toBeLessThan(text.indexOf('2026-12-20'));
    expect(text).toContain('href="2026-12-21/precedents.html"');
  });

  it('formats durations', () => {
    expect([duration(20), duration(1139), duration(3900)]).toEqual(['20s', '19m', '1h 5m']);
  });
});

describe('morning report story', () => {
  it('tells the night, the watch, restarts, agents and the approve count', async () => {
    const at = (minutes: number) =>
      new Date(Date.parse('2026-12-23T08:00:00Z') + minutes * 60_000).toISOString();
    await generateReport(
      inputs([
        event('run.started', { ts: at(0), data: { totalCases: 2 } }),
        event('case.opened', { ts: at(1), caseId: 'a', data: { rule: 'python:S4790' } }),
        event('cost', {
          ts: at(2),
          agent: 'judge',
          data: { model: 'g-pro', inputTokens: 1, outputTokens: 1 },
        }),
        event('cost', {
          ts: at(3),
          agent: 'judge',
          data: { model: 'g-lite', inputTokens: 1, outputTokens: 1 },
        }),
        event('cost', {
          ts: at(3),
          agent: 'judge',
          data: { model: 'g-lite', inputTokens: 1, outputTokens: 1 },
        }),
        event('cost', { ts: at(3), agent: 'judge', data: { bad: true } }),
        event('ruling', {
          ts: at(4),
          caseId: 'a',
          agent: 'judge',
          data: { verdict: 'SAFE', confidence: 0.9 },
        }),
        event('run.crashed_detected', { ts: at(5) }),
        event('heartbeat', { ts: at(200), agent: 'bailiff', summary: 'watch' }),
        event('heartbeat', { ts: at(390), caseId: 'a', agent: 'verifier' }),
      ]),
      dir,
    );
    const page = await read('index.html');
    expect(page).toContain('<strong>13:30 IST</strong>');
    expect(page).toContain('<strong>20:00 IST</strong>');
    expect(page).toContain('<strong>1</strong> SonarQube re-checks');
    expect(page).toContain('<strong>1 restart</strong>');
    expect(page).toContain('On GitHub: approve 1 SAFE verdict →');
    expect(page).toContain('Weak hash (MD5/SHA-1)');
    expect(page).toContain('SonarQube: “');
    expect(page).toContain('<code>g-pro, g-lite · 3 calls</code>');
    expect(page).toContain('<code>Tirion</code>');
    const casePage = (await readdir(join(dir, 'case')))[0] ?? '';
    expect(await read(join('case', casePage))).toContain('IST</time>');
  });

  it('points to the docket issue when nothing waits', async () => {
    await generateReport(inputs([event('run.started', { data: { totalCases: 0 } })]), dir);
    expect(await read('index.html')).toContain('See the GitHub docket issue');
  });
});
