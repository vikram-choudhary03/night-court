import { ReportSchema, type Report } from '../reporter/index.js';

/** A valid report for tests: no real run, no real URLs beyond the docket placeholder. */
export function sampleReport(overrides: Partial<Report> = {}): Report {
  return ReportSchema.parse({
    schemaVersion: 1,
    sample: false,
    runId: 'run-2026-12-21',
    date: '2026-12-21',
    docketUrl: 'https://example.com/docket/2026-12-21/',
    headline: {
      casesHeard: 12,
      casesOnDocket: 14,
      durationSeconds: 3600,
      fixesMerged: 3,
      ruledSafe: 5,
      hungJuries: 1,
      needsHuman: 2,
      costUsd: 4.2,
      inputTokens: 1000,
      outputTokens: 500,
      restarts: 0,
      agentsMarkedSafe: 0,
    },
    safeVerdicts: [],
    hungJuries: [],
    needsHuman: [],
    fixed: [],
    ...overrides,
  });
}
