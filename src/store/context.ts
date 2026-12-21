import { join, resolve } from 'node:path';
import { nodeFs, type FsOps } from './fs.js';
import { JsonFiles, type CorruptFileHandler } from './json-files.js';

/** Default root of all run directories, relative to the working directory. */
export const DEFAULT_RUNS_DIR = join('.omega', 'runs');

export interface StoreOptions {
  /** Root of the run directories; default `.omega/runs`. Tests pass a temp dir. */
  rootDir?: string;
  /** Called for every corrupt or truncated file a read meets; the file is treated as absent. */
  onCorrupt?: CorruptFileHandler;
  /** File system operations; default `node:fs/promises`. */
  fs?: FsOps;
  /** Clock for timestamps the store writes itself; default `new Date()`. */
  now?: () => Date;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Ids become directory names, so only a conservative, traversal-free character set is allowed. */
export function isSafeId(id: string): boolean {
  return SAFE_ID.test(id);
}

export function assertSafeId(kind: 'runId' | 'caseId', id: string): string {
  if (!isSafeId(id)) {
    throw new Error(
      `${kind} ${JSON.stringify(id)} cannot be used as a path segment: use 1-128 letters, digits, ` +
        `'.', '_' or '-', starting with a letter or digit`,
    );
  }
  return id;
}

/**
 * Shared plumbing of the stores. Layout under the root:
 *
 *   <runId>/cases/<caseId>/case.json, case-file.json, argument-<side>.json, ruling.json,
 *                          checkpoint.json, fix-attempts/attempt-<n>.json
 *   <runId>/steps/<sha256(stepKey)>.json
 */
export class StoreContext {
  readonly root: string;
  readonly files: JsonFiles;
  readonly now: () => Date;

  constructor(options: StoreOptions = {}) {
    this.root = resolve(options.rootDir ?? DEFAULT_RUNS_DIR);
    this.files = new JsonFiles(options.fs ?? nodeFs, options.onCorrupt);
    this.now = options.now ?? (() => new Date());
  }

  runDir(runId: string): string {
    return join(this.root, assertSafeId('runId', runId));
  }

  casesDir(runId: string): string {
    return join(this.runDir(runId), 'cases');
  }

  caseDir(runId: string, caseId: string): string {
    return join(this.casesDir(runId), assertSafeId('caseId', caseId));
  }

  stepsDir(runId: string): string {
    return join(this.runDir(runId), 'steps');
  }

  /** Ids of the cases that have a directory in the run, sorted. */
  async listCaseIds(runId: string): Promise<string[]> {
    return (await this.files.list(this.casesDir(runId))).filter(isSafeId);
  }
}
