import type { Journal } from './journal.js';

export interface NightSummary {
  readonly runId: string;
  readonly totalCases: number;
  /** Cases that reached the end of their workflow. */
  readonly done: number;
  /** Cases that threw; each is queued for a human. */
  readonly failed: number;
}

/** The Court Reporter. A stub until it is built: it only notes that the night is over. */
export async function reportNight(journal: Journal, summary: NightSummary): Promise<void> {
  await journal.log({
    agent: 'reporter',
    type: 'step.completed',
    summary: `court reporter (stub): ${summary.done} of ${summary.totalCases} case(s) heard`,
  });
}
