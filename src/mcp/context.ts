/** Where the tools find the court's files, and how text leaves the server. */
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { MOCK_ROOT, openRunPorts, readLatestRun, type NightOptions } from '../court/index.js';
import { createLock } from '../court/types.js';
import { findRunDir, resolveRunsRoot } from '../log/index.js';
import { DEFAULT_PRECEDENT_STORE, PrecedentMemory } from '../precedents/index.js';
import { buildRunView, type CaseView } from '../reporter/model.js';
import { clean, loadRunInputs } from '../reporter/index.js';
import { createSonarClient, type SonarClient } from '../sonar/index.js';
import { DEFAULT_RUNS_DIR } from '../store/index.js';

export interface McpDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly runsRoot?: string;
  /** Case store of real runs. */
  readonly storeRoot?: string;
  readonly mockRoot?: string;
  readonly precedentsPath?: string;
  /** For tests; defaults to SonarQube Cloud with env SONAR_TOKEN. */
  readonly sonar?: Pick<SonarClient, 'acceptIssue'>;
  /** For tests; defaults to the court's own mock and real ports. */
  readonly openPorts?: NightOptions['open'];
}

export function createContext(deps: McpDeps = {}) {
  const env = deps.env ?? process.env;
  const mockRoot = deps.mockRoot ?? MOCK_ROOT;
  let memory: PrecedentMemory | undefined;
  return {
    env,
    mockRoot,
    runsRoot: deps.runsRoot ?? resolveRunsRoot(env),
    storeRoot: deps.storeRoot ?? DEFAULT_RUNS_DIR,
    openPorts: deps.openPorts ?? openRunPorts({ mockRoot, env }),
    memory: (): PrecedentMemory =>
      (memory ??= new PrecedentMemory({
        storePath: deps.precedentsPath ?? DEFAULT_PRECEDENT_STORE,
      })),
    sonar: (): Pick<SonarClient, 'acceptIssue'> =>
      deps.sonar ?? createSonarClient({ token: env.SONAR_TOKEN ?? '', cacheRoot: false }),
    /** Human decisions are written one at a time. */
    decisions: createLock(),
  };
}

export type McpContext = ReturnType<typeof createContext>;

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD/;

/** `clean`, after removing the exact values of this process's secrets (whatever they look like). */
export function scrubText(text: string, env: NodeJS.ProcessEnv): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name) && value && value.length >= 6) {
      out = out.replaceAll(value, '[redacted]');
    }
  }
  return clean(out);
}

/** Every string in a JSON value, scrubbed. */
export function scrub(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === 'string') return scrubText(value, env);
  if (Array.isArray(value)) return value.map((item) => scrub(item, env));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, env)]));
}

export interface Run {
  readonly runId: string;
  readonly runDir: string;
  readonly mock: boolean;
  readonly storeRoot: string;
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** The named run, or the latest court run. */
export async function openRun(ctx: McpContext, wanted?: string): Promise<Run> {
  const runId = wanted ?? (await readLatestRun(ctx.runsRoot))?.runId;
  if (runId === undefined) throw new Error('no court run yet; call run_case first');
  const runDir = await findRunDir(ctx.runsRoot, runId);
  if (runDir === undefined) throw new Error(`no run ${runId} in the runs directory`);
  const mockRun = join(ctx.mockRoot, runId);
  const mock = await exists(mockRun);
  return { runId, runDir, mock, storeRoot: mock ? join(mockRun, 'store') : ctx.storeRoot };
}

export async function casesOf(run: Run): Promise<CaseView[]> {
  const inputs = await loadRunInputs({ runDir: run.runDir, storeRoot: run.storeRoot });
  return inputs.events.length === 0 ? [] : buildRunView(inputs).cases;
}

export async function caseOf(run: Run, caseId: string): Promise<CaseView> {
  const found = (await casesOf(run)).find((c) => c.id === caseId);
  if (found === undefined) throw new Error(`case ${caseId} is not in run ${run.runId}`);
  return found;
}
