import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type AgentName,
  type CourtEvent,
  CourtEventSchema,
  type CostData,
} from '../contracts/events.js';
import type { CaseStep } from '../contracts/case.js';
import {
  DEFAULT_TIME_ZONE,
  EVENTS_FILE,
  MINUTES_FILE,
  assertPathSegment,
  assertTimeZone,
  resolveRunsRoot,
  wallClock,
} from './config.js';
import { CostTally, type CostTotals } from './cost.js';
import { LineSplitter, parseEventLines, readEventsBuffer } from './events-file.js';
import { writeMinutes } from './minutes.js';
import { findRunDir, runDirPath } from './runs.js';

export interface CourtLoggerOptions {
  runId: string;
  /** Root of runs/<date>/<runId>/; defaults to $NIGHT_COURT_RUNS_DIR or ./runs. */
  runsRoot?: string;
  /**
   * Date directory (YYYY-MM-DD). Defaults to the directory this run already has (so a resumed run
   * keeps writing to the same log), else today's date in `timeZone`.
   */
  date?: string;
  /** IANA zone for the run date and the minutes; defaults to Asia/Kolkata (IST). */
  timeZone?: string;
  /** Clock for event timestamps; injectable for tests. */
  now?: () => Date;
}

/** An event to log; `runId` comes from the logger and `ts` defaults to now. */
export type CourtEventInput = Omit<CourtEvent, 'ts' | 'runId'> & { ts?: string };

/** One model call to record as a `cost` event. */
export interface CostInput extends CostData {
  agent: AgentName;
  caseId?: string;
  step?: CaseStep;
  /** Defaults to "<model>: <in> in / <out> out tokens". */
  summary?: string;
}

/**
 * Appends validated CourtEvents to runs/<date>/<runId>/events.jsonl, one JSON object per line.
 * Every append is fsynced before it resolves, and appends are serialised in call order.
 */
export class CourtLogger {
  readonly eventsPath: string;
  readonly minutesPath: string;
  private readonly tally = new CostTally();
  private queue: Promise<void> = Promise.resolve();
  /** Set when the file ends in a partial line (a crash mid-write): the next append starts a fresh line. */
  private needsNewline = false;

  private constructor(
    readonly runId: string,
    readonly runDir: string,
    readonly timeZone: string,
    private readonly now: () => Date,
  ) {
    this.eventsPath = join(runDir, EVENTS_FILE);
    this.minutesPath = join(runDir, MINUTES_FILE);
  }

  /** Opens (creating if needed) the run's log; picks up the cost totals of events already in it. */
  static async open(options: CourtLoggerOptions): Promise<CourtLogger> {
    const runId = assertPathSegment(options.runId, 'run id');
    const timeZone = assertTimeZone(options.timeZone ?? DEFAULT_TIME_ZONE);
    const now = options.now ?? (() => new Date());
    const runsRoot = options.runsRoot ?? resolveRunsRoot();
    const runDir =
      options.date === undefined
        ? ((await findRunDir(runsRoot, runId)) ??
          runDirPath(runsRoot, wallClock(now(), timeZone).date, runId))
        : runDirPath(runsRoot, options.date, runId);
    await mkdir(runDir, { recursive: true });

    const logger = new CourtLogger(runId, runDir, timeZone, now);
    const existing = await readEventsBuffer(runDir);
    logger.needsNewline = existing.length > 0 && existing.at(-1) !== 0x0a;
    for (const event of parseEventLines(new LineSplitter().push(existing))) {
      logger.tally.addEvent(event);
    }
    return logger;
  }

  /** Validates and appends one event; resolves with the stored event once it is on disk. */
  async log(input: CourtEventInput): Promise<CourtEvent> {
    const event = CourtEventSchema.parse({
      ...input,
      ts: input.ts ?? this.now().toISOString(),
      runId: this.runId,
    });
    const done = this.queue.then(async () => {
      await this.append(`${JSON.stringify(event)}\n`);
      this.tally.addEvent(event);
    });
    this.queue = done.catch(() => undefined);
    await done;
    return event;
  }

  /** Records one model call as a `cost` event; the running total is in `costTotals`. */
  cost(input: CostInput): Promise<CourtEvent> {
    const { agent, caseId, step, model, inputTokens, outputTokens } = input;
    return this.log({
      agent,
      caseId,
      step,
      type: 'cost',
      summary: input.summary ?? `${model}: ${inputTokens} in / ${outputTokens} out tokens`,
      data: { model, inputTokens, outputTokens },
    });
  }

  /** Token totals over every cost event in this run's log, including ones from before a restart. */
  get costTotals(): CostTotals {
    return this.tally.totals();
  }

  /** Waits for queued appends, then (re)writes minutes.md from the events file. */
  async writeMinutes(): Promise<string> {
    await this.queue;
    return writeMinutes(this.runDir, { timeZone: this.timeZone });
  }

  private async append(line: string): Promise<void> {
    const handle = await open(this.eventsPath, 'a');
    try {
      await handle.write(this.needsNewline ? `\n${line}` : line);
      await handle.sync();
      this.needsNewline = false;
    } finally {
      await handle.close();
    }
  }
}
