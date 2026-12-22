import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { PrecedentSchema, type Precedent } from '../contracts/index.js';
import { readEvents } from '../log/index.js';
import { CaseStore } from '../store/index.js';
import type { CaseRecord, ReportInputs } from './model.js';

async function loadCaseRecord(
  store: CaseStore,
  runId: string,
  caseId: string,
): Promise<CaseRecord> {
  const [stored, caseFile, args, ruling, fixAttempts] = await Promise.all([
    store.loadCase(runId, caseId),
    store.loadCaseFile(runId, caseId),
    store.loadArguments(runId, caseId),
    store.loadRuling(runId, caseId),
    store.loadFixAttempts(runId, caseId),
  ]);
  return { caseId, case: stored, caseFile, arguments: args, ruling, fixAttempts };
}

/** Precedents from a JSON file holding an array of the Precedent contract. */
export async function loadPrecedents(path: string): Promise<Precedent[]> {
  return z.array(PrecedentSchema).parse(JSON.parse(await readFile(path, 'utf8')));
}

export interface LoadOptions {
  /** runs/<date>/<runId>/, holding events.jsonl. */
  runDir: string;
  /** Root of the case store; default `.omega/runs`. */
  storeRoot?: string | undefined;
  precedents?: Precedent[];
}

/** Reads a finished run: its event log, plus whatever the case store holds for each case. */
export async function loadRunInputs(options: LoadOptions): Promise<ReportInputs> {
  const events = await readEvents(options.runDir);
  const runId = events[0]?.runId;
  if (runId === undefined) throw new Error(`no court events in ${options.runDir}`);
  const store = new CaseStore(
    options.storeRoot === undefined ? {} : { rootDir: options.storeRoot },
  );
  const caseIds = await store.listCaseIds(runId);
  const cases = await Promise.all(caseIds.map((caseId) => loadCaseRecord(store, runId, caseId)));
  return { events, cases, precedents: options.precedents ?? [] };
}
