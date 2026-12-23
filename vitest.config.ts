import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'spikes/**/*.test.ts', 'web/src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      // spikes/ is throwaway evidence, not product code: tested but not counted in coverage.
      // web/src/**/*.ts is the site's logic; its .astro templates are checked by the site build.
      include: ['src/**/*.ts', 'web/src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/testkit.ts',
        'web/src/**/*.test.ts',
        'web/src/**/*.d.ts',
        'web/dist/**',
        'web/node_modules/**',
        'web/.astro/**',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
