/** The real run: SonarQube Cloud, the configured model, the Tirion fixer and GitHub. */
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { createCourtAgents, createRepoReader, defaultModelFactory } from '../agents/index.js';
import { PrecedentMemory } from '../precedents/index.js';
import { createSonarClient, type FetchLike } from '../sonar/index.js';
import { DEFAULT_RUNS_DIR as DEFAULT_STORE_DIR } from '../store/index.js';
import { createGhAdapter, createSonarAdapter } from '../verifier/index.js';
import { createFixPort } from './fixPort.js';
import type { CourtPorts } from './types.js';

const required = z.string({ error: 'is required' }).trim().min(1, 'is required');

const RealEnvSchema = z.object({
  // Named on purpose: a real run is never the default of an unset variable.
  MODEL_PROVIDER: z.enum(['anthropic', 'openai-compatible'], {
    error: 'must be set to anthropic or openai-compatible (or use --mock-models)',
  }),
  SONAR_TOKEN: required,
  SONAR_TARGET_PROJECT: required,
  SONAR_ORG: required,
  TARGET_REPO_DIR: required,
  TARGET_GH_REPO: required.refine((v) => v.split('/').length === 2, 'must be owner/name'),
  FIX_BASE_BRANCH: z.string().trim().optional(),
});

export interface RealPortsOptions {
  readonly runId: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly storeRoot?: string;
  readonly precedentsPath?: string;
  /** For tests; defaults to the real network. */
  readonly fetch?: FetchLike;
  readonly minIntervalMs?: number;
  /** Sonar response cache; defaults to the client's own, `false` turns it off. */
  readonly cacheRoot?: string | false;
}

export function createRealRunPorts(options: RealPortsOptions): {
  ports: CourtPorts;
  storeRoot: string;
} {
  const env = options.env ?? process.env;
  const parsed = RealEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${String(i.path[0])} ${i.message}`);
    throw new Error(`A real court run needs more configuration: ${problems.join('; ')}`);
  }
  const settings = parsed.data;
  const createModel = defaultModelFactory(env);
  const storeRoot = options.storeRoot ?? DEFAULT_STORE_DIR;
  const sonar = createSonarClient({
    token: settings.SONAR_TOKEN,
    runId: options.runId,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.cacheRoot === undefined ? {} : { cacheRoot: options.cacheRoot }),
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
  });
  const repo = createRepoReader(settings.TARGET_REPO_DIR);
  const ports: CourtPorts = {
    // The watch asks for fresh answers; a cached page would hide new issues all night.
    docket: (options) =>
      sonar.searchSecurityIssues(settings.SONAR_TARGET_PROJECT, { fresh: options?.fresh === true }),
    createAgents: (log, onMoreEvidence, availability) =>
      createCourtAgents({
        repo,
        log,
        onMoreEvidence,
        availability,
        createModel,
        ruleDescription: async (rule) =>
          (await sonar.getRule(rule, settings.SONAR_ORG)).description,
      }),
    precedents: new PrecedentMemory(
      options.precedentsPath ? { storePath: options.precedentsPath } : {},
    ),
    fix: createFixPort(
      {
        repoDir: settings.TARGET_REPO_DIR,
        ghRepo: settings.TARGET_GH_REPO,
        mode: 'real',
        env,
        ...(settings.FIX_BASE_BRANCH ? { baseBranch: settings.FIX_BASE_BRANCH } : {}),
      },
      { rootDir: storeRoot },
    ),
    verifier: {
      projectKey: settings.SONAR_TARGET_PROJECT,
      sleep: (ms) => delay(ms),
      sonar: createSonarAdapter(sonar),
      gh: createGhAdapter({ repo: settings.TARGET_GH_REPO }),
    },
  };
  return { ports, storeRoot };
}
