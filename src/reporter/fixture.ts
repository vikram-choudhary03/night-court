import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  ArgumentSchema,
  CaseFileSchema,
  CaseSchema,
  FixAttemptSchema,
  RulingSchema,
} from '../contracts/index.js';
import { CaseStore } from '../store/index.js';
import { FIXTURE_EVENTS_PATH } from '../tui/source.js';
import { loadPrecedents, loadRunInputs } from './load.js';
import type { ReportInputs } from './model.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

const FixtureCasesSchema = z.array(
  z.object({
    case: CaseSchema,
    caseFile: CaseFileSchema.optional(),
    arguments: z.array(ArgumentSchema).default([]),
    ruling: RulingSchema.optional(),
    fixAttempts: z.array(FixAttemptSchema).default([]),
  }),
);

/**
 * The committed sample run: the terminal view's event log plus case work products. The products
 * are written to a throwaway case store and read back, so the sample takes the same path as a
 * real run.
 */
export async function loadFixtureInputs(): Promise<ReportInputs> {
  const raw = await readFile(join(FIXTURES, 'cases.json'), 'utf8');
  const cases = FixtureCasesSchema.parse(JSON.parse(raw));
  const precedents = await loadPrecedents(join(FIXTURES, 'precedents.json'));
  const root = await mkdtemp(join(tmpdir(), 'night-court-report-'));
  try {
    const store = new CaseStore({ rootDir: root });
    const runId = 'run-2026-12-21-2200';
    for (const item of cases) {
      await store.saveCase(runId, item.case);
      if (item.caseFile) await store.saveCaseFile(runId, item.caseFile);
      if (item.ruling) await store.saveRuling(runId, item.ruling);
      for (const argument of item.arguments) await store.saveArgument(runId, argument);
      for (const fix of item.fixAttempts) await store.saveFixAttempt(runId, item.case.id, fix);
    }
    const runDir = dirname(FIXTURE_EVENTS_PATH);
    return await loadRunInputs({ runDir, storeRoot: root, precedents });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
