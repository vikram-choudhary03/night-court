import { describe, expect, it } from 'vitest';
import type { PrState } from './ports.js';
import { recheckFix } from './recheck.js';

const gh = (state: PrState) => ({ prState: () => Promise.resolve(state) });

describe('recheckFix', () => {
  it.each([
    ['merged', false, true, 'holding'],
    ['merged', true, false, 'still lists'],
    ['open', false, false, 'no longer merged'],
    ['closed', false, false, 'no longer merged'],
  ] as const)('a %s PR (issue open: %s)', async (state, stillOpen, ok, reason) => {
    const result = await recheckFix({ prNumber: 4, stillOpen }, gh(state));
    expect(result.ok).toBe(ok);
    expect(result.reason).toContain(reason);
  });
});
