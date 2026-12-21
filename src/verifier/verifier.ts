import type { Case, CourtEvent, EvidenceItem, FixAttempt, Ruling } from '../contracts/index.js';
import type { PrIssue } from '../sonar/index.js';
import type { FixerPort, GhPort, SonarPort } from './ports.js';

export const DEFAULT_POLL_INTERVAL_MS = 30_000;
export const DEFAULT_MAX_POLL_INTERVAL_MS = 120_000;
export const DEFAULT_BACKOFF_FACTOR = 1.5;
export const DEFAULT_TIMEOUT_MS = 20 * 60_000;
export const DEFAULT_MAX_APPEALS = 2;

export interface VerifyDeps {
  sonar: SonarPort;
  gh: GhPort;
  fixer: FixerPort;
  /** SonarCloud project key of the target repository (never hard-coded). */
  projectKey: string;
  runId: string;
  emit: (event: CourtEvent) => void;
  sleep: (ms: number) => Promise<void>;
  /** Clock in ms. */
  now: () => number;
  /** First gap between gate polls; defaults to 30 s. */
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
  backoffFactor?: number;
  /** Give up waiting for the gate after this long; defaults to 20 min. */
  timeoutMs?: number;
  /** Re-fixes allowed after a failed gate; defaults to 2. */
  maxAppeals?: number;
  /** ISO timestamp source for events; defaults to the clock. */
  timestamp?: () => string;
}

export interface VerifyInput {
  case: Case;
  ruling: Ruling;
  fixAttempt: FixAttempt;
}

export type VerifyStatus =
  | 'merged'
  | 'already_merged'
  | 'closed'
  /** No merge: appeals exhausted, gate timed out, or the fixer left no PR. The case goes to humans. */
  | 'hung_jury';

export interface VerifyResult {
  status: VerifyStatus;
  /** Why the case hung, or a note on the outcome. */
  reason: string;
  /** Every fix attempt seen, in order; the last one is the one judged. */
  attempts: FixAttempt[];
  appeals: number;
  prNumber?: number;
}

type GateOutcome = 'OK' | 'ERROR' | 'TIMEOUT';

/** Turn Sonar PR issues into evidence the Fixer can cite in its next attempt. */
export function issuesToEvidence(issues: readonly PrIssue[]): EvidenceItem[] {
  return issues.map((issue) => {
    const item: EvidenceItem = {
      id: `sonar-${issue.key}`,
      kind: 'sonar_issue',
      summary: `${issue.rule} (${issue.severity}) in ${issue.file}: ${issue.message}`,
    };
    if (issue.line !== undefined) {
      item.location = {
        file: issue.file,
        startLine: issue.line,
        endLine: issue.line,
        snippet: '',
      };
    }
    return item;
  });
}

/**
 * Judge a fix PR by its SonarQube quality gate. Merges only on gate OK; on ERROR appeals to the
 * Fixer (at most `maxAppeals` times), then declares a hung jury. Safe to re-run after a crash.
 */
export async function verify(input: VerifyInput, deps: VerifyDeps): Promise<VerifyResult> {
  const maxAppeals = deps.maxAppeals ?? DEFAULT_MAX_APPEALS;
  const attempts: FixAttempt[] = [input.fixAttempt];
  let appeals = 0;

  const event = (
    type: CourtEvent['type'],
    summary: string,
    data?: Record<string, unknown>,
  ): void => {
    const ts = deps.timestamp?.() ?? new Date(deps.now()).toISOString();
    const base: Omit<CourtEvent, 'summary' | 'data'> = {
      ts,
      runId: deps.runId,
      caseId: input.case.id,
      step: 'verify',
      agent: 'verifier',
      type,
    };
    deps.emit(data === undefined ? { ...base, summary } : { ...base, summary, data });
  };

  const finish = (status: VerifyStatus, reason: string, pr: number | undefined): VerifyResult => {
    const result: VerifyResult = { status, reason, attempts, appeals };
    if (pr !== undefined) result.prNumber = pr;
    return result;
  };

  const hang = (reason: string, pr: number | undefined): VerifyResult => {
    event('hung_jury', `hung jury: ${reason}; no merge, case goes to the human queue`, {
      reason,
      appeals,
      ...(pr === undefined ? {} : { prNumber: pr }),
    });
    return finish('hung_jury', reason, pr);
  };

  for (;;) {
    const current = attempts[attempts.length - 1] ?? input.fixAttempt;
    const pr = current.prNumber;
    let evidence: EvidenceItem[];

    if (pr === undefined) {
      evidence = [
        {
          id: `fix-attempt-${current.attempt}`,
          kind: 'note',
          summary: `Fix attempt ${current.attempt} ended as ${current.outcome} without opening a PR`,
        },
      ];
      event('verify.failed', evidence[0]?.summary ?? 'no PR to verify', {
        attempt: current.attempt,
      });
    } else {
      const state = await deps.gh.prState(pr);
      if (state === 'merged') {
        event('verify.passed', `PR #${pr} is already merged; recorded`, {
          prNumber: pr,
          alreadyMerged: true,
        });
        return finish('already_merged', 'PR was already merged', pr);
      }
      if (state === 'closed') {
        event('verify.failed', `PR #${pr} is closed without merge; recorded`, {
          prNumber: pr,
          closed: true,
        });
        return finish('closed', 'PR was closed without merge', pr);
      }

      const gate = await pollGate(deps, pr);
      if (gate === 'TIMEOUT') {
        const minutes = (deps.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 60_000;
        return hang(`quality gate gave no result within ${minutes} min (timeout)`, pr);
      }
      if (gate === 'OK') {
        const merge = await deps.gh.mergeSquash(pr);
        if (merge === 'already_closed') {
          event('verify.failed', `PR #${pr} was closed before it could be merged`, {
            prNumber: pr,
            closed: true,
          });
          return finish('closed', 'PR was closed without merge', pr);
        }
        event('verify.passed', `PR #${pr} passed the quality gate and was merged`, {
          prNumber: pr,
          attempt: current.attempt,
          alreadyMerged: merge === 'already_merged',
        });
        return finish(merge === 'merged' ? 'merged' : 'already_merged', 'gate OK', pr);
      }

      const issues = await deps.sonar.listPrIssues(deps.projectKey, pr);
      evidence = issuesToEvidence(issues);
      event('verify.failed', `PR #${pr} failed the quality gate with ${issues.length} issue(s)`, {
        prNumber: pr,
        attempt: current.attempt,
        issues: issues.length,
      });
    }

    if (appeals >= maxAppeals) return hang(`gate failed after ${appeals} appeal(s)`, pr);

    appeals += 1;
    const next = current.attempt + 1;
    event('appeal', `appeal ${appeals}/${maxAppeals}: back to the fixer as attempt ${next}`, {
      appeal: appeals,
      attempt: next,
      evidence,
    });
    event('handoff', `verifier hands case to fixer (attempt ${next})`, {
      to: 'fixer',
      attempt: next,
    });
    attempts.push(await deps.fixer.fix(input.case, input.ruling, next, evidence));
  }
}

/** Poll the gate with growing gaps until OK/ERROR or the deadline. PENDING/NONE keep polling. */
async function pollGate(deps: VerifyDeps, pr: number): Promise<GateOutcome> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const factor = deps.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
  const maxGap = deps.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS;
  let gap = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = deps.now() + timeoutMs;

  for (;;) {
    const status = await deps.sonar.prGateStatus(deps.projectKey, pr);
    if (status === 'OK' || status === 'ERROR') return status;
    if (deps.now() + gap > deadline) return 'TIMEOUT';
    await deps.sleep(gap);
    gap = Math.min(Math.round(gap * factor), maxGap);
  }
}
