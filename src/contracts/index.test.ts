import { describe, expect, it } from 'vitest';
import * as contracts from './index.js';

describe('contracts barrel', () => {
  it('re-exports every schema module', () => {
    expect(contracts.CaseSchema).toBeDefined();
    expect(contracts.CaseFileSchema).toBeDefined();
    expect(contracts.RulingSchema).toBeDefined();
    expect(contracts.CourtEventSchema).toBeDefined();
    expect(contracts.CheckpointSchema).toBeDefined();
  });
});
