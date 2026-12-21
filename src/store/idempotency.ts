import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { CaseStepSchema, type CaseStep } from '../contracts/index.js';
import { StoreContext, assertSafeId, type StoreOptions } from './context.js';

/**
 * Idempotency key of one step of one case: `<caseId>:<step>:<attempt>`.
 *
 * Scope: the key is unique within a run, not across runs; it has no runId on purpose (the PLAYBOOK
 * signature). Keys are only ever checked against a {@link StepLedger}, which is bound to one run.
 */
export function stepKey(caseId: string, step: CaseStep, attempt: number): string {
  assertSafeId('caseId', caseId);
  CaseStepSchema.parse(step);
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`attempt must be a positive integer, got ${attempt}`);
  }
  return `${caseId}:${step}:${attempt}`;
}

const StepMarkerSchema = z.object({
  key: z.string().min(1),
  doneAt: z.iso.datetime({ offset: true }),
});

/**
 * Durable record of the finished steps of one run, at `<root>/<runId>/steps/`. Each done key is its
 * own atomically written, fsynced marker file, so `alreadyDone` survives a restart and concurrent
 * markers never race on a shared file.
 */
export class StepLedger {
  private readonly ctx: StoreContext;
  private readonly dir: string;

  constructor(
    readonly runId: string,
    options: StoreOptions = {},
  ) {
    this.ctx = new StoreContext(options);
    this.dir = this.ctx.stepsDir(runId);
  }

  /** True when the step was marked done in this run. A corrupt marker counts as not done (reported). */
  async alreadyDone(key: string): Promise<boolean> {
    const marker = await this.ctx.files.read(this.markerPath(key), StepMarkerSchema, (m) =>
      m.key === key ? undefined : `marker is for ${JSON.stringify(m.key)}`,
    );
    return marker !== undefined;
  }

  /** Records the step as done. Idempotent: an existing marker is kept as it is. */
  async markStepDone(key: string): Promise<void> {
    if (key.length === 0) throw new Error('step key must not be empty');
    if (await this.alreadyDone(key)) return;
    await this.ctx.files.write(this.markerPath(key), StepMarkerSchema, {
      key,
      doneAt: this.ctx.now().toISOString(),
    });
  }

  /**
   * Runs `effect` unless the step is already done, then marks it done; resolves to whether it ran.
   * A crash after the effect but before the marker is written re-runs the effect on resume, so the
   * effect itself must be idempotent or guarded (at-least-once, like every external call here).
   */
  async runOnce(key: string, effect: () => Promise<void>): Promise<boolean> {
    if (await this.alreadyDone(key)) return false;
    await effect();
    await this.markStepDone(key);
    return true;
  }

  private markerPath(key: string): string {
    return join(this.dir, `${createHash('sha256').update(key).digest('hex')}.json`);
  }
}
