/** Which calls the court had finished with when it died, read from what it left on disk. */
import type { CaseStep } from '../contracts/index.js';
import type { MockCall } from '../court/index.js';
import { CaseStore, StepLedger, stepKey } from '../store/index.js';
import { callKey, type RunRecord } from './checks.js';

interface Disk {
  readonly runId: string;
  readonly cases: CaseStore;
  readonly ledger: StepLedger;
  readonly record: RunRecord;
}

const stepDone = (disk: Disk, caseId: string, step: CaseStep): Promise<boolean> =>
  disk.ledger.alreadyDone(stepKey(caseId, step, 1));

async function spoke(disk: Disk, caseId: string, side: string): Promise<boolean> {
  const stored = await disk.cases.loadArguments(disk.runId, caseId);
  return stored.some((a) => a.side === side);
}

/**
 * Paid or one-off work (models, fixer, merge) is settled once its result is stored. Reads and the
 * precedent write, which is idempotent, run again with their step until the step is marked done.
 */
async function isSettled(disk: Disk, call: MockCall): Promise<boolean> {
  const { runId, cases, record } = disk;
  const { op, caseId = '' } = call;
  switch (op) {
    case 'docket':
    case 'ruledCaseIds':
      return record.events.some((e) => e.type === 'run.started');
    case 'investigate':
      return (await cases.loadCaseFile(runId, caseId)) !== undefined;
    case 'prosecute':
      return spoke(disk, caseId, 'prosecution');
    case 'defend':
      return spoke(disk, caseId, 'defense');
    case 'judge':
    case 'findSimilar':
      return (await cases.loadRuling(runId, caseId)) !== undefined;
    case 'record':
      return stepDone(disk, caseId, 'judge');
    case 'fix':
      return (await cases.loadFixAttempts(runId, caseId)).some((a) => a.attempt === call.attempt);
    case 'mergeSquash': {
      const prs = record.github.flatMap((e) =>
        e.op === 'open' && e.caseId === caseId ? [e.pr] : [],
      );
      return record.github.some((e) => e.op === 'merge' && prs.includes(e.pr));
    }
    case 'prState':
    case 'prGateStatus':
    case 'listPrIssues':
      return stepDone(disk, caseId, 'verify');
  }
}

/** Keys of the calls in `record` whose outcome is already under `storeRoot`. */
export async function settledCalls(
  storeRoot: string,
  runId: string,
  record: RunRecord,
): Promise<Set<string>> {
  const options = { rootDir: storeRoot };
  const disk: Disk = {
    runId,
    cases: new CaseStore(options),
    ledger: new StepLedger(runId, options),
    record,
  };
  const settled = new Set<string>();
  for (const call of record.calls) {
    if (await isSettled(disk, call)) settled.add(callKey(call));
  }
  return settled;
}
