import { join } from 'node:path';
import { CheckpointSchema, type Checkpoint } from '../contracts/index.js';
import { StoreContext, type StoreOptions } from './context.js';

const CHECKPOINT_FILE = 'checkpoint.json';

/**
 * One checkpoint per case per run, at `<root>/<runId>/cases/<caseId>/checkpoint.json`. Every save
 * is fsynced (temp file, fsync, rename, fsync directory). A corrupt or truncated checkpoint reads as
 * absent and is reported through `onCorrupt`, so resume never crashes on it.
 */
export class CheckpointStore {
  private readonly ctx: StoreContext;

  constructor(options: StoreOptions = {}) {
    this.ctx = new StoreContext(options);
  }

  async save(checkpoint: Checkpoint): Promise<void> {
    return this.ctx.files.write(
      this.path(checkpoint.runId, checkpoint.caseId),
      CheckpointSchema,
      checkpoint,
    );
  }

  async load(runId: string, caseId: string): Promise<Checkpoint | undefined> {
    return this.ctx.files.read(this.path(runId, caseId), CheckpointSchema, (cp) =>
      cp.runId === runId && cp.caseId === caseId
        ? undefined
        : `checkpoint is for ${cp.runId}/${cp.caseId}, expected ${runId}/${caseId}`,
    );
  }

  /** Readable checkpoints of the run whose case is not done, sorted by case id: what to resume. */
  async listIncomplete(runId: string): Promise<Checkpoint[]> {
    const caseIds = await this.ctx.listCaseIds(runId);
    const checkpoints = await Promise.all(caseIds.map((caseId) => this.load(runId, caseId)));
    return checkpoints.filter((cp): cp is Checkpoint => cp !== undefined && cp.nextStep !== 'done');
  }

  /**
   * Marks a case finished (`nextStep: 'done'`). Idempotent: a case that is already done is returned
   * unchanged without a write. Throws when the case has no readable checkpoint.
   */
  async markDone(runId: string, caseId: string): Promise<Checkpoint> {
    const current = await this.load(runId, caseId);
    if (current === undefined) {
      throw new Error(`No readable checkpoint for case ${caseId} in run ${runId}`);
    }
    if (current.nextStep === 'done') return current;
    const done: Checkpoint = {
      ...current,
      nextStep: 'done',
      savedAt: this.ctx.now().toISOString(),
    };
    await this.save(done);
    return done;
  }

  private path(runId: string, caseId: string): string {
    return join(this.ctx.caseDir(runId, caseId), CHECKPOINT_FILE);
  }
}
