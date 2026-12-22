import type { CourtEvent } from '../contracts/index.js';
import { readEvents, type CourtEventInput, type CourtLogger } from '../log/index.js';

/** Events that describe something that happened once; a re-run after a crash must not repeat them. */
const ONCE: ReadonlySet<CourtEvent['type']> = new Set([
  'run.started',
  'run.finished',
  'case.opened',
  'step.completed',
  'ruling',
  'fix.pr_opened',
  'verify.passed',
  'verify.failed',
  'appeal',
  'hung_jury',
  'handoff',
]);

/** Whether this type of event may be logged only once per identity. */
export function isOnceEvent(event: CourtEventInput | CourtEvent): boolean {
  return ONCE.has(event.type);
}

/** Identity of an event: which case, step and agent, and which PR or fix attempt it speaks about. */
export function eventKey(event: CourtEventInput | CourtEvent): string {
  const which = event.data?.['prNumber'] ?? event.data?.['attempt'] ?? '';
  return [event.type, event.caseId ?? '', event.step ?? '', event.agent, String(which)].join('|');
}

/** Called before an event is logged, e.g. to persist what it announces. */
export type BeforeLog = (event: CourtEventInput) => Promise<void>;

/**
 * The court log of one run that survives re-runs: an event of a "once" type that is already in
 * events.jsonl is not appended again. The file itself is the record, so no second ledger can drift.
 */
export class Journal {
  private constructor(
    private readonly logger: CourtLogger,
    private readonly seen: Set<string>,
    /** The events the run had when it was opened. */
    readonly history: readonly CourtEvent[],
  ) {}

  static async open(logger: CourtLogger): Promise<Journal> {
    const history = await readEvents(logger.runDir);
    return new Journal(logger, new Set(history.map(eventKey)), history);
  }

  has(event: CourtEventInput): boolean {
    return this.seen.has(eventKey(event));
  }

  /** Appends the event unless it is a repeat. */
  async log(event: CourtEventInput): Promise<void> {
    const once = isOnceEvent(event);
    const key = eventKey(event);
    if (once && this.seen.has(key)) return;
    this.seen.add(key);
    try {
      await this.logger.log(event);
    } catch (error) {
      this.seen.delete(key);
      throw error;
    }
  }
}
