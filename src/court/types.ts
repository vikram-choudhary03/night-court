import type { CourtAgents, LogFn } from '../agents/index.js';
import type {
  Case,
  CaseFile,
  CaseStep,
  FixAttempt,
  Precedent,
  Ruling,
} from '../contracts/index.js';
import type { FixInput } from '../fixer/index.js';
import type { ModelAvailability } from '../models/index.js';
import type { SimilarQuery } from '../precedents/index.js';
import type { CaseStore, CheckpointStore, StepLedger } from '../store/index.js';
import type { GhPort, SonarPort } from '../verifier/index.js';
import type { Journal } from './journal.js';

/** Precedent memory as the court uses it (implemented by `PrecedentMemory`). */
export interface PrecedentPort {
  findSimilar(query: SimilarQuery): Promise<Precedent[]>;
  record(ruling: Ruling, subject: Case): Promise<Precedent>;
  ruledCaseIds(): Promise<Set<string>>;
}

export interface FixContext {
  readonly runId: string;
  readonly caseId: string;
  /** Sink for the fixer's own events (cost, fix.pr_opened). */
  readonly log: LogFn;
}

/** One attempt of the Fixer. Must be safe to call again for the same case and attempt. */
export type FixPortFn = (input: FixInput, context: FixContext) => Promise<FixAttempt>;

export interface VerifierPorts {
  readonly sonar: SonarPort;
  readonly gh: GhPort;
  readonly projectKey: string;
  readonly sleep: (ms: number) => Promise<void>;
}

/** Everything outside the court: the only place where mock and real runs differ. */
export interface CourtPorts {
  /** The open security issues of the target project. */
  readonly docket: (options?: { readonly fresh?: boolean }) => Promise<Case[]>;
  readonly createAgents: (
    log: LogFn,
    onMoreEvidence: (file: CaseFile) => unknown,
    availability?: ModelAvailability,
  ) => CourtAgents;
  readonly precedents: PrecedentPort;
  readonly fix: FixPortFn;
  readonly verifier: VerifierPorts;
}

/** Test seam: called after a step's work and again after its checkpoint. Throw to simulate a kill. */
export type Boundary = (
  caseId: string,
  step: CaseStep,
  phase: 'effect' | 'checkpoint',
) => void | Promise<void>;

/** The process "died": never treated as a failure of one case. */
export class CourtKilled extends Error {
  constructor(message = 'court killed') {
    super(message);
    this.name = 'CourtKilled';
  }
}

export interface CourtContext {
  readonly runId: string;
  readonly ports: CourtPorts;
  readonly journal: Journal;
  /** Models out of quota, shared by every case of the run. */
  readonly models: ModelAvailability;
  readonly cases: CaseStore;
  readonly checkpoints: CheckpointStore;
  readonly ledger: StepLedger;
  readonly now: () => Date;
  readonly boundary?: Boundary | undefined;
  /** Serialises fixer work: all attempts share one checkout. */
  readonly fixLock: <T>(task: () => Promise<T>) => Promise<T>;
}

export function createLock(): <T>(task: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };
}
