/** Second look at a merged fix: a merge can be reverted, and a passing PR may not clear the issue. */
import type { GhPort } from './ports.js';

export interface RecheckInput {
  readonly prNumber: number;
  /** The issue was still open on the previous look and is open now. */
  readonly stillOpen: boolean;
}

export interface RecheckResult {
  readonly ok: boolean;
  readonly reason: string;
}

export async function recheckFix(
  { prNumber, stillOpen }: RecheckInput,
  gh: Pick<GhPort, 'prState'>,
): Promise<RecheckResult> {
  const state = await gh.prState(prNumber);
  if (state !== 'merged') {
    return { ok: false, reason: `PR #${prNumber} is ${state}, no longer merged` };
  }
  if (stillOpen) {
    return {
      ok: false,
      reason: `SonarQube still lists the issue after PR #${prNumber} was merged`,
    };
  }
  return { ok: true, reason: `PR #${prNumber} is merged and holding` };
}
