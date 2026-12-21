import { join } from 'node:path';
import {
  ArgumentSchema,
  CaseFileSchema,
  CaseSchema,
  FixAttemptSchema,
  RulingSchema,
  type Argument,
  type Case,
  type CaseFile,
  type FixAttempt,
  type Ruling,
} from '../contracts/index.js';
import { StoreContext, type StoreOptions } from './context.js';
import { expectField } from './json-files.js';

const ARGUMENT_SIDES = ArgumentSchema.shape.side.options;
const FIX_ATTEMPTS_DIR = 'fix-attempts';
const FIX_ATTEMPT_FILE = /^attempt-([1-9]\d*)\.json$/;

/**
 * Persists the work products of each case in a run: Case, CaseFile, the two Arguments, Ruling and
 * FixAttempts. Every file is written atomically and validated against its contract when read back;
 * a corrupt file reads as absent and is reported through `onCorrupt`. Saving is an overwrite, so
 * repeating a save after a crash is harmless.
 */
export class CaseStore {
  private readonly ctx: StoreContext;

  constructor(options: StoreOptions = {}) {
    this.ctx = new StoreContext(options);
  }

  /** Ids of the cases stored for a run, sorted. */
  async listCaseIds(runId: string): Promise<string[]> {
    return this.ctx.listCaseIds(runId);
  }

  async saveCase(runId: string, value: Case): Promise<void> {
    return this.ctx.files.write(this.file(runId, value.id, 'case.json'), CaseSchema, value);
  }

  async loadCase(runId: string, caseId: string): Promise<Case | undefined> {
    return this.ctx.files.read(
      this.file(runId, caseId, 'case.json'),
      CaseSchema,
      expectField('id', (c: Case) => c.id, caseId),
    );
  }

  async saveCaseFile(runId: string, value: CaseFile): Promise<void> {
    return this.ctx.files.write(
      this.file(runId, value.caseId, 'case-file.json'),
      CaseFileSchema,
      value,
    );
  }

  async loadCaseFile(runId: string, caseId: string): Promise<CaseFile | undefined> {
    return this.ctx.files.read(
      this.file(runId, caseId, 'case-file.json'),
      CaseFileSchema,
      expectField('caseId', (f: CaseFile) => f.caseId, caseId),
    );
  }

  /** Stores one side's argument; a later save for the same side replaces it. */
  async saveArgument(runId: string, value: Argument): Promise<void> {
    return this.ctx.files.write(
      this.argumentFile(runId, value.caseId, value.side),
      ArgumentSchema,
      value,
    );
  }

  /** The stored arguments of a case, prosecution first. */
  async loadArguments(runId: string, caseId: string): Promise<Argument[]> {
    const loaded = await Promise.all(
      ARGUMENT_SIDES.map((side) =>
        this.ctx.files.read(this.argumentFile(runId, caseId, side), ArgumentSchema, (arg) =>
          arg.caseId === caseId && arg.side === side
            ? undefined
            : `argument is ${arg.side} for ${arg.caseId}, expected ${side} for ${caseId}`,
        ),
      ),
    );
    return loaded.filter((arg) => arg !== undefined);
  }

  async saveRuling(runId: string, value: Ruling): Promise<void> {
    return this.ctx.files.write(this.file(runId, value.caseId, 'ruling.json'), RulingSchema, value);
  }

  async loadRuling(runId: string, caseId: string): Promise<Ruling | undefined> {
    return this.ctx.files.read(
      this.file(runId, caseId, 'ruling.json'),
      RulingSchema,
      expectField('caseId', (r: Ruling) => r.caseId, caseId),
    );
  }

  /** Stores one fix attempt in its own file, so attempts never overwrite each other. */
  async saveFixAttempt(runId: string, caseId: string, value: FixAttempt): Promise<void> {
    const valid = FixAttemptSchema.parse(value);
    await this.ctx.files.write(
      this.fixAttemptFile(runId, caseId, valid.attempt),
      FixAttemptSchema,
      valid,
    );
  }

  /** The stored fix attempts of a case, ordered by attempt number. */
  async loadFixAttempts(runId: string, caseId: string): Promise<FixAttempt[]> {
    const names = await this.ctx.files.list(
      join(this.ctx.caseDir(runId, caseId), FIX_ATTEMPTS_DIR),
    );
    const attempts = names.flatMap((name) => {
      const match = FIX_ATTEMPT_FILE.exec(name);
      return match?.[1] === undefined ? [] : [Number(match[1])];
    });
    const loaded = await Promise.all(
      attempts.map((attempt) =>
        this.ctx.files.read(
          this.fixAttemptFile(runId, caseId, attempt),
          FixAttemptSchema,
          expectField('attempt', (f: FixAttempt) => f.attempt, attempt),
        ),
      ),
    );
    return loaded.filter((fix) => fix !== undefined).sort((a, b) => a.attempt - b.attempt);
  }

  private file(runId: string, caseId: string, name: string): string {
    return join(this.ctx.caseDir(runId, caseId), name);
  }

  private argumentFile(runId: string, caseId: string, side: Argument['side']): string {
    return this.file(runId, caseId, `argument-${side}.json`);
  }

  private fixAttemptFile(runId: string, caseId: string, attempt: number): string {
    return join(this.ctx.caseDir(runId, caseId), FIX_ATTEMPTS_DIR, `attempt-${attempt}.json`);
  }
}
