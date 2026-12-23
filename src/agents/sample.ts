/** Runs the four agents on one real SonarQube issue and writes the transcript as markdown. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { Argument, Case, CaseFile, Ruling } from '../contracts/index.js';
import { CourtLogger, readEvents } from '../log/index.js';
import { createModel, loadModelConfig, type MockScript } from '../models/index.js';
import { createSonarClient, type FetchLike } from '../sonar/index.js';
import { createCourtAgents } from './court.js';
import { createRepoReader } from './repo.js';

const optional = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const SampleEnvSchema = z.object({
  TARGET_REPO_DIR: z.string().min(1, 'set it to a checkout of the repository under review'),
  SONAR_TOKEN: optional,
  SONAR_ORG: optional,
  SONAR_PROJECT_KEY: optional,
  SAMPLE_ISSUE_KEY: optional,
  SAMPLE_OUT: optional,
});

export const DEFAULT_SAMPLE_OUT = 'docs/sample-case.md';
const DEFAULT_ORG = 'vikram-choudhary03';
const DEFAULT_PROJECT = 'vikram-choudhary03_streamlink';

/** Canned replies for MODEL_PROVIDER=mock: they exercise the pipeline and judge nothing. */
export const SAMPLE_MOCK_SCRIPT: MockScript = {
  investigator: () =>
    JSON.stringify({
      enclosingFunction: null,
      callers: [],
      dataSources: [],
      codeContext: 'unknown',
      evidence: [{ kind: 'note', summary: 'mock model: nothing was investigated' }],
    }),
  prosecutor: () =>
    JSON.stringify({
      claims: [],
      evidenceRefs: [],
      attackPath: null,
      concedes: true,
      reason: 'mock model: no attack was looked for',
    }),
  defender: () => JSON.stringify({ claims: ['mock defense'], evidenceRefs: ['E1'] }),
  judge: () =>
    JSON.stringify({
      verdict: 'UNSURE',
      pattern: 'other',
      confidence: 0,
      reasoning: 'mock model: no real judgement was made',
      citedPrecedents: [],
    }),
};

export interface SampleOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** For tests; defaults to the real network. */
  readonly fetch?: FetchLike;
  readonly minIntervalMs?: number;
  readonly runsRoot?: string;
}

export interface SampleResult {
  readonly outFile: string;
  readonly ruling: Ruling;
}

/** A production Python file makes the most telling sample; any issue with a line will do. */
export function pickCase(cases: readonly Case[], wantedKey?: string): Case {
  const found =
    wantedKey === undefined
      ? (cases.find((c) => c.line !== undefined && c.file.startsWith('src/')) ??
        cases.find((c) => c.line !== undefined))
      : cases.find((c) => c.sonarIssueKey === wantedKey);
  if (found === undefined) {
    throw new Error(
      wantedKey === undefined ? 'no open security issue found' : `issue ${wantedKey} not found`,
    );
  }
  return found;
}

const block = (value: unknown): string => `~~~~json\n${JSON.stringify(value, null, 2)}\n~~~~`;

export interface Transcript {
  readonly mock: boolean;
  readonly courtCase: Case;
  readonly caseFile: CaseFile;
  readonly prosecution: Argument;
  readonly defense: Argument;
  readonly ruling: Ruling;
  readonly events: readonly { agent: string; type: string; summary: string }[];
  readonly models: readonly { model: string; inputTokens: number; outputTokens: number }[];
}

export function renderTranscript(t: Transcript): string {
  const warning = t.mock
    ? '> **MOCK RUN.** No model was called; the arguments and ruling below are canned.\n\n'
    : '';
  return [
    `# Sample case: ${t.courtCase.rule} in ${t.courtCase.file}`,
    '',
    `${warning}## Issue`,
    block(t.courtCase),
    '## Case file (investigator)',
    block(t.caseFile),
    '## Prosecution',
    block(t.prosecution),
    '## Defense',
    block(t.defense),
    '## Ruling (judge)',
    block(t.ruling),
    '## Court log',
    t.events
      .map((e) => `- ${e.agent} \`${e.type}\`: ${e.summary.split('\n').join(' ')}`)
      .join('\n'),
    '## Tokens',
    t.models.map((m) => `- ${m.model}: ${m.inputTokens} in / ${m.outputTokens} out`).join('\n'),
    '',
  ].join('\n');
}

export async function runSampleCase(options: SampleOptions = {}): Promise<SampleResult> {
  const env = options.env ?? process.env;
  const parsed = SampleEnvSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => String(i.path[0])).join(', ');
    throw new Error(`Missing or invalid environment variable(s): ${names}`);
  }
  const settings = parsed.data;
  const config = loadModelConfig(env);
  const mock = config.provider === 'mock';
  const sonar = createSonarClient({
    token: settings.SONAR_TOKEN ?? '',
    cacheRoot: false,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
  });
  const cases = await sonar.searchSecurityIssues(settings.SONAR_PROJECT_KEY ?? DEFAULT_PROJECT);
  const courtCase = pickCase(cases, settings.SAMPLE_ISSUE_KEY);

  const runId = `sample-${courtCase.id}-${Date.now()}`;
  const logger = await CourtLogger.open({
    runId,
    ...(options.runsRoot === undefined ? {} : { runsRoot: options.runsRoot }),
  });
  let secondLook: CaseFile | undefined;
  const court = createCourtAgents({
    onMoreEvidence: (file) => {
      secondLook = file;
    },
    repo: createRepoReader(settings.TARGET_REPO_DIR),
    log: (event) => logger.log(event),
    createModel: (role, modelName) =>
      createModel(role, config, { maxTokens: 4096, mockScript: SAMPLE_MOCK_SCRIPT, modelName }),
    ruleDescription: async (key) => {
      const rule = await sonar.getRule(key, settings.SONAR_ORG ?? DEFAULT_ORG);
      return `${rule.name}. ${rule.description}`.trim().slice(0, 4000);
    },
  });

  const caseFile = await court.investigate(courtCase);
  const [prosecution, defense] = await Promise.all([
    court.prosecute(caseFile),
    court.defend(caseFile),
  ]);
  const ruling = await court.judge(caseFile, prosecution, defense, []);
  const events = await readEvents(logger.runDir);

  const outFile = resolve(settings.SAMPLE_OUT ?? DEFAULT_SAMPLE_OUT);
  await mkdir(dirname(outFile), { recursive: true });
  const markdown = renderTranscript({
    mock,
    courtCase,
    // The judge may have sent the investigator back; show what it finally saw.
    caseFile: secondLook ?? caseFile,
    prosecution,
    defense,
    ruling,
    events: events.filter((e) => e.type !== 'cost'),
    models: logger.costTotals.byModel,
  });
  await writeFile(outFile, markdown);
  return { outFile, ruling };
}
