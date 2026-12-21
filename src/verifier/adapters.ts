import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { SonarClient } from '../sonar/index.js';
import type { GhPort, MergeResult, PrState, SonarPort } from './ports.js';

/** Runs a program with an argument array (never a shell) and returns stdout. */
export type ExecFn = (file: string, args: readonly string[]) => Promise<string>;

export const defaultExec: ExecFn = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else reject(new Error(`${file} failed: ${stderr.trim() || error.message}`));
    });
  });

const PrViewSchema = z.object({ state: z.enum(['OPEN', 'MERGED', 'CLOSED']) });

export interface GhAdapterOptions {
  /** `owner/name` of the repository whose PRs are verified. */
  repo: string;
  exec?: ExecFn;
}

/** GhPort over the `gh` CLI. */
export function createGhAdapter(options: GhAdapterOptions): GhPort {
  const exec = options.exec ?? defaultExec;
  const repo = options.repo;

  async function prState(pr: number): Promise<PrState> {
    const out = await exec('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'state']);
    const { state } = PrViewSchema.parse(JSON.parse(out));
    return state === 'OPEN' ? 'open' : state === 'MERGED' ? 'merged' : 'closed';
  }

  async function mergeSquash(pr: number): Promise<MergeResult> {
    // Check first so a re-run after a crash neither fails nor double-merges.
    const before = await prState(pr);
    if (before === 'merged') return 'already_merged';
    if (before === 'closed') return 'already_closed';
    try {
      await exec('gh', ['pr', 'merge', String(pr), '--squash', '--repo', repo]);
      return 'merged';
    } catch (error) {
      // Lost a race with another merge or close between the check and the merge.
      const after = await prState(pr).catch(() => 'open' as const);
      if (after === 'merged') return 'already_merged';
      if (after === 'closed') return 'already_closed';
      throw error;
    }
  }

  return { prState, mergeSquash };
}

/** SonarPort over the src/sonar client. */
export function createSonarAdapter(
  client: Pick<SonarClient, 'prGateStatus' | 'listPrIssues'>,
): SonarPort {
  return {
    prGateStatus: (project, pr) => client.prGateStatus(project, pr),
    listPrIssues: (project, pr) => client.listPrIssues(project, pr),
  };
}
