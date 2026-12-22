import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { nodeFs, writeFileAtomic } from '../store/index.js';
import { COURT_PID_FILE } from '../tui/source.js';

/** Writes `<runDir>/court.pid`, which the live view reads to know the court is still there. */
export async function claimPid(runDir: string): Promise<void> {
  await writeFileAtomic(nodeFs, join(runDir, COURT_PID_FILE), `${process.pid}\n`);
}

export async function releasePid(runDir: string): Promise<void> {
  await rm(join(runDir, COURT_PID_FILE), { force: true });
}
