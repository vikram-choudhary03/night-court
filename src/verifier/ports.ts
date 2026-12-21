import type { Case, EvidenceItem, FixAttempt, Ruling } from '../contracts/index.js';
import type { GateStatus, PrIssue } from '../sonar/index.js';

/** The Fixer (P9). Declared here so the Verifier does not depend on the Fixer's code. */
export interface FixerPort {
  fix(
    courtCase: Case,
    ruling: Ruling,
    attempt: number,
    appealEvidence?: EvidenceItem[],
  ): Promise<FixAttempt>;
}

export type PrState = 'open' | 'merged' | 'closed';
export type MergeResult = 'merged' | 'already_merged' | 'already_closed';

/** Pull requests on the target repository (GitHub). */
export interface GhPort {
  prState(pr: number): Promise<PrState>;
  /** Squash-merges; must report (not throw on) a PR that is already merged or closed. */
  mergeSquash(pr: number): Promise<MergeResult>;
}

/** SonarQube Cloud, scoped by the caller to one project. */
export interface SonarPort {
  prGateStatus(project: string, pr: number): Promise<GateStatus>;
  listPrIssues(project: string, pr: number): Promise<PrIssue[]>;
}
