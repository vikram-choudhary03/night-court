import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCourtEventLine } from '../contracts/events.js';
import { CourtLogger } from './logger.js';

// 2026-12-21T19:00Z is already 22 December in IST (00:30).
const NOW = new Date('2026-12-21T19:00:00.000Z');
const clock = (): Date => NOW;

describe('CourtLogger', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'nc-logger-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const openLogger = (runId = 'run-1') => CourtLogger.open({ runId, runsRoot: root, now: clock });

  async function lines(logger: CourtLogger): Promise<string[]> {
    return (await readFile(logger.eventsPath, 'utf8')).split('\n');
  }

  it('creates runs/<IST date>/<runId>/ and appends one JSON line per event', async () => {
    const logger = await openLogger();
    expect(logger.runDir).toBe(join(root, '2026-12-22', 'run-1'));
    expect(logger.timeZone).toBe('Asia/Kolkata');
    const stored = await logger.log({
      agent: 'system',
      type: 'run.started',
      summary: 'In session',
    });
    expect(stored).toMatchObject({ ts: NOW.toISOString(), runId: 'run-1', summary: 'In session' });
    await logger.log({
      agent: 'bailiff',
      type: 'case.opened',
      caseId: 'case-1',
      summary: 'Opened',
    });
    const written = await lines(logger);
    expect(written).toHaveLength(3);
    expect(written[2]).toBe('');
    expect(parseCourtEventLine(written[0] ?? '')).toEqual(stored);
  });

  it('keeps an explicit timestamp and uses an explicit date and zone', async () => {
    const logger = await CourtLogger.open({
      runId: 'run-2',
      runsRoot: root,
      date: '2026-01-02',
      timeZone: 'UTC',
    });
    expect(logger.runDir).toBe(join(root, '2026-01-02', 'run-2'));
    const ts = '2026-01-02T03:04:05+05:30';
    expect((await logger.log({ ts, agent: 'clerk', type: 'handoff', summary: 'x' })).ts).toBe(ts);
  });

  it('defaults to the real clock and today in IST', async () => {
    const logger = await CourtLogger.open({ runId: 'run-now', runsRoot: root });
    const event = await logger.log({ agent: 'system', type: 'run.started', summary: 'now' });
    expect(Date.now() - Date.parse(event.ts)).toBeLessThan(60_000);
    expect(logger.runDir).toMatch(/\d{4}-\d{2}-\d{2}[/\\]run-now$/);
  });

  it('rejects invalid events without writing them', async () => {
    const logger = await openLogger();
    await expect(logger.log({ agent: 'judge', type: 'cost', summary: 'no data' })).rejects.toThrow(
      /cost event needs data/,
    );
    await logger.log({ agent: 'judge', type: 'ruling', summary: 'ok' });
    expect(await lines(logger)).toHaveLength(2);
  });

  it('writes concurrent appends in call order', async () => {
    const logger = await openLogger();
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        logger.log({ agent: 'clerk', type: 'step.completed', summary: `event ${index}` }),
      ),
    );
    const summaries = (await lines(logger))
      .map((line) => parseCourtEventLine(line)?.summary)
      .filter((summary) => summary !== undefined);
    expect(summaries).toEqual(Array.from({ length: 20 }, (_, index) => `event ${index}`));
  });

  it('records cost events and keeps a running total', async () => {
    const logger = await openLogger();
    const first = await logger.cost({
      agent: 'judge',
      caseId: 'case-1',
      step: 'judge',
      model: 'claude-opus-5-5',
      inputTokens: 1000,
      outputTokens: 200,
    });
    expect(first).toMatchObject({
      type: 'cost',
      summary: 'claude-opus-5-5: 1000 in / 200 out tokens',
      data: { model: 'claude-opus-5-5', inputTokens: 1000, outputTokens: 200 },
    });
    await logger.cost({
      agent: 'defender',
      model: 'claude-sonnet-5-5',
      inputTokens: 50,
      outputTokens: 5,
      summary: 'defence',
    });
    expect(logger.costTotals).toMatchObject({ calls: 2, inputTokens: 1050, outputTokens: 205 });
    await expect(
      logger.cost({ agent: 'judge', model: '', inputTokens: 1, outputTokens: 1 }),
    ).rejects.toThrow();
    expect(logger.costTotals.calls).toBe(2);
  });

  it('resumes an existing run: same directory, cost totals carried over', async () => {
    const first = await CourtLogger.open({ runId: 'run-3', runsRoot: root, date: '2026-12-21' });
    await first.cost({ agent: 'judge', model: 'm', inputTokens: 10, outputTokens: 1 });
    const resumed = await openLogger('run-3');
    expect(resumed.runDir).toBe(first.runDir);
    expect(resumed.costTotals).toMatchObject({ calls: 1, inputTokens: 10, outputTokens: 1 });
  });

  it('starts a fresh line after a crash left a partial line', async () => {
    const runDir = join(root, '2026-12-22', 'run-4');
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, 'events.jsonl'), '{"ts":"2026-12-21T19:00:00Z","runId":"ru');
    const logger = await openLogger('run-4');
    await logger.log({ agent: 'system', type: 'run.crashed_detected', summary: 'resumed' });
    await logger.log({ agent: 'system', type: 'step.resumed', summary: 'again' });
    const written = await lines(logger);
    expect(written).toHaveLength(4);
    expect(parseCourtEventLine(written[0] ?? '')).toBeUndefined();
    expect(parseCourtEventLine(written[1] ?? '')?.summary).toBe('resumed');
    expect(parseCourtEventLine(written[2] ?? '')?.summary).toBe('again');
  });

  it('writes minutes after pending appends', async () => {
    const logger = await openLogger();
    void logger.log({ agent: 'system', type: 'run.started', summary: 'Court is in session' });
    const path = await logger.writeMinutes();
    expect(path).toBe(logger.minutesPath);
    expect(await readFile(path, 'utf8')).toContain(
      '00:30:00  🏛️ SYSTEM        Court is in session',
    );
  });

  it('refuses unsafe run ids, bad dates and unknown time zones', async () => {
    await expect(openLogger('../escape')).rejects.toThrow(/not a safe directory name/);
    await expect(openLogger('.hidden')).rejects.toThrow(/not a safe directory name/);
    await expect(
      CourtLogger.open({ runId: 'r', runsRoot: root, date: '22-12-2026' }),
    ).rejects.toThrow(/YYYY-MM-DD/);
    await expect(
      CourtLogger.open({ runId: 'r', runsRoot: root, timeZone: 'Mars/Olympus' }),
    ).rejects.toThrow(RangeError);
  });
});
