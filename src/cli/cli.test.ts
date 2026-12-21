import { describe, expect, it } from 'vitest';
import { courtMain } from './court.js';
import { watchMain } from './watch.js';

describe('court placeholder', () => {
  it('distinguishes a new run from a resume', () => {
    expect(courtMain(['--new'])).toContain('new run');
    expect(courtMain([])).toContain('resuming');
  });
});

describe('watch placeholder', () => {
  it('distinguishes the fixture from the latest run', () => {
    expect(watchMain(['--fixture'])).toContain('fixture');
    expect(watchMain([])).toContain('latest run');
  });
});
