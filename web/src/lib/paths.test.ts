import { describe, expect, it, vi } from 'vitest';
import { rel, rootFor } from './paths';

const at = (path: string) => new URL(`https://example.test${path}`);

describe('rootFor', () => {
  it('is ./ at the top and ../ per folder below it', () => {
    expect(rootFor(at('/'))).toBe('./');
    expect(rootFor(at('/index.html'))).toBe('./');
    expect(rootFor(at('/case/case-1.html'))).toBe('../');
    expect(rootFor(at('/2026-12-23/case/case-1.html'))).toBe('../../');
  });

  it('counts folders below a site base path', () => {
    vi.stubEnv('BASE_URL', '/night-court/');
    try {
      expect(rootFor(at('/night-court/case/case-1.html'))).toBe('../');
      expect(rootFor(at('/elsewhere/case/case-1.html'))).toBe('../../');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('rel', () => {
  it('makes a site path relative to the current page', () => {
    expect(rel(at('/index.html'), 'case/case-1.html')).toBe('./case/case-1.html');
    expect(rel(at('/case/case-1.html'), 'index.html')).toBe('../index.html');
    expect(rel(at('/case/case-1.html'), '/precedents.html')).toBe('../precedents.html');
    expect(rel(at('/case/case-1.html'), './precedents.html')).toBe('../precedents.html');
  });
});
