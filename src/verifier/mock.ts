import type { Case, EvidenceItem, FixAttempt, Ruling } from '../contracts/index.js';
import type { GateStatus, PrIssue } from '../sonar/index.js';
import type { FixerPort, GhPort, MergeResult, PrState, SonarPort } from './ports.js';

export interface MockPortsOptions {
  /** Gate answers handed out in order; the last one repeats. Defaults to `['OK']`. */
  gates?: GateStatus[];
  issues?: PrIssue[];
  initialState?: PrState;
}

export interface MockPorts {
  sonar: SonarPort;
  gh: GhPort;
  fixer: FixerPort;
  /** PRs that mergeSquash really merged (in the mock). */
  merged: number[];
  /** Appeal evidence the mock fixer received, per call. */
  fixCalls: { attempt: number; evidence: EvidenceItem[] | undefined }[];
}

/** In-memory ports for dry runs (`--mock`): no gh, no Sonar, no Fixer is ever called. */
export function createMockPorts(options: MockPortsOptions = {}): MockPorts {
  const gates = options.gates ?? ['OK'];
  let polls = 0;
  let state: PrState = options.initialState ?? 'open';
  const merged: number[] = [];
  const fixCalls: MockPorts['fixCalls'] = [];
  const prFor = (attempt: number): number => 1000 + attempt;

  const sonar: SonarPort = {
    prGateStatus: () => {
      const status = gates[Math.min(polls, gates.length - 1)] ?? 'OK';
      polls += 1;
      return Promise.resolve(status);
    },
    listPrIssues: () => Promise.resolve(options.issues ?? []),
  };

  const gh: GhPort = {
    prState: () => Promise.resolve(state),
    mergeSquash: (pr): Promise<MergeResult> => {
      if (state !== 'open')
        return Promise.resolve(state === 'merged' ? 'already_merged' : 'already_closed');
      state = 'merged';
      merged.push(pr);
      return Promise.resolve('merged');
    },
  };

  const fixer: FixerPort = {
    fix: (_case: Case, _ruling: Ruling, attempt: number, evidence?: EvidenceItem[]) => {
      fixCalls.push({ attempt, evidence });
      state = 'open';
      const result: FixAttempt = {
        attempt,
        branch: `mock/fix-${attempt}`,
        prNumber: prFor(attempt),
        outcome: 'pr_opened',
      };
      return Promise.resolve(result);
    },
  };

  return { sonar, gh, fixer, merged, fixCalls };
}
