import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type CourtEvent, CourtEventSchema } from '../contracts/events.js';
import { readEvents } from './events-file.js';
import { renderMinuteLine, renderMinutes, writeMinutes } from './minutes.js';

const FIXTURE_RUN = fileURLToPath(new URL('./fixtures/sample-run', import.meta.url));

function event(overrides: Partial<CourtEvent>): CourtEvent {
  return CourtEventSchema.parse({
    ts: '2026-12-21T20:12:07.000Z',
    runId: 'run-1',
    agent: 'system',
    type: 'step.started',
    summary: 'something happened',
    ...overrides,
  });
}

describe('renderMinuteLine', () => {
  it('renders a ruling from its data in IST by default', () => {
    const ruling = event({
      caseId: 'case-17',
      agent: 'judge',
      type: 'ruling',
      summary: '',
      data: { rule: 'python:S4790', verdict: 'SAFE', confidence: 0.91, citedPrecedents: ['P-3'] },
    });
    expect(renderMinuteLine(ruling)).toBe(
      '01:42:07  ⚖️ JUDGE         Case #17 (python:S4790): SAFE, confidence 0.91 — cites P-3',
    );
  });

  it('uses the configured time zone', () => {
    expect(renderMinuteLine(event({}), { timeZone: 'UTC' })).toBe(
      '20:12:07  🏛️ SYSTEM        something happened',
    );
  });

  it('keeps a ruling summary and adds citations only when it lacks them', () => {
    const data = { verdict: 'EXPLOITABLE', citedPrecedents: ['P-1', 'P-4'] };
    const base = { agent: 'judge' as const, type: 'ruling' as const, data };
    expect(renderMinuteLine(event({ ...base, summary: 'Guilty' }))).toMatch(
      /Guilty — cites P-1, P-4$/,
    );
    expect(renderMinuteLine(event({ ...base, summary: 'Guilty, cites P-1' }))).toMatch(
      /Guilty, cites P-1$/,
    );
  });

  it('falls back gracefully when a ruling has no usable data', () => {
    const line = renderMinuteLine(
      event({ agent: 'judge', type: 'ruling', summary: '', data: { verdict: 'MAYBE' } }),
    );
    expect(line).toMatch(/JUDGE {9}ruling$/);
  });

  it('collapses multi-line summaries and labels empty ones by type', () => {
    expect(renderMinuteLine(event({ summary: 'one\n  two\tthree ' }))).toMatch(/one two three$/);
    expect(renderMinuteLine(event({ summary: '', caseId: 'c9', type: 'appeal' }))).toMatch(
      /Case #c9: appeal$/,
    );
    expect(renderMinuteLine(event({ summary: '  ', type: 'handoff' }))).toMatch(/ {2}handoff$/);
  });

  it('renders cost lines with and without a running total', () => {
    const cost = event({
      agent: 'judge',
      type: 'cost',
      data: { model: 'claude-opus-5-5', inputTokens: 15420, outputTokens: 2210 },
    });
    expect(renderMinuteLine(cost)).toMatch(/💰 claude-opus-5-5: 15,420 in \/ 2,210 out tokens$/);
    const running = { calls: 2, inputTokens: 20000, outputTokens: 3000, byModel: [] };
    expect(renderMinuteLine(cost, { running })).toMatch(/\(run total 20,000 in \/ 3,000 out\)$/);
  });
});

describe('renderMinutes', () => {
  it('renders the sample run as readable minutes', async () => {
    const events = await readEvents(FIXTURE_RUN);
    expect(events).toHaveLength(20);
    await expect(renderMinutes(events)).toMatchFileSnapshot('./fixtures/sample-run/minutes.md');
  });

  it('renders an empty run', () => {
    expect(renderMinutes([], { runId: 'run-empty', timeZone: 'UTC' })).toMatchInlineSnapshot(`
      "# Court minutes — run run-empty

      Times are shown in UTC. 0 events recorded.

      ## Record

      No events recorded yet.

      ## Rulings

      No rulings yet.

      ## Model usage

      No model calls recorded.
      "
    `);
  });

  it('uses a longer fence when a summary contains backticks', () => {
    const minutes = renderMinutes([event({ summary: 'ran ```npm ci``` twice' })]);
    expect(minutes).toContain('````text\n');
    expect(minutes).toMatch(/\n````\n/);
  });

  it('counts rulings without a recorded verdict', () => {
    const minutes = renderMinutes([event({ agent: 'judge', type: 'ruling', summary: 'done' })]);
    expect(minutes).toContain('- unrecorded: 1');
  });
});

describe('writeMinutes', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nc-minutes-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes minutes.md next to events.jsonl', async () => {
    const line = JSON.stringify(event({ runId: 'run-7', summary: 'Court is in session' }));
    await writeFile(join(dir, 'events.jsonl'), `${line}\n`);
    const path = await writeMinutes(dir, { timeZone: 'UTC' });
    expect(path).toBe(join(dir, 'minutes.md'));
    const minutes = await readFile(path, 'utf8');
    expect(minutes).toContain('# Court minutes — run run-7');
    expect(minutes).toContain('20:12:07  🏛️ SYSTEM        Court is in session');
  });

  it('names an empty run after its directory', async () => {
    const minutes = await readFile(await writeMinutes(dir), 'utf8');
    expect(minutes.split('\n')[0]).toMatch(/^# Court minutes — run nc-minutes-/);
  });
});
