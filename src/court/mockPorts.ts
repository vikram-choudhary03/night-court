/**
 * `--mock-models`: a three-case docket over a tiny generated repository, scripted models and fake
 * GitHub/SonarQube. No network, no key, and nothing is written to any real repository.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createCourtAgents, createRepoReader } from '../agents/index.js';
import type { Case } from '../contracts/index.js';
import { createModel, mockModelConfig, type MockScript } from '../models/index.js';
import { PrecedentMemory } from '../precedents/index.js';
import { createFixPort } from './fixPort.js';
import { recordCalls } from './mockCalls.js';
import { appendGithubLog, readGithubLog } from './mockGithub.js';
import type { CourtPorts } from './types.js';

const FILES: Readonly<Record<string, string>> = {
  'src/cache.py': [
    'import hashlib',
    '',
    'def cache_key(url):',
    '    return hashlib.md5(url.encode()).hexdigest()',
    '',
  ].join('\n'),
  'src/fetch.py': [
    'import requests',
    '',
    'def fetch(url):',
    '    return requests.get(url, verify=False)',
    '',
  ].join('\n'),
  'src/jitter.py': ['import random', '', 'def delay():', '    return random.random()', ''].join(
    '\n',
  ),
};

function mockCase(n: number, rule: string, file: string, line: number, message: string): Case {
  return {
    id: `case-MOCK${n}`,
    sonarIssueKey: `MOCK${n}`,
    rule,
    severity: 'MEDIUM',
    file,
    line,
    message,
    tags: [],
    status: 'open',
  };
}

export const MOCK_DOCKET: readonly Case[] = [
  mockCase(1, 'python:S4790', 'src/cache.py', 4, 'Weak hash algorithm.'),
  mockCase(2, 'python:S4830', 'src/fetch.py', 4, 'Server certificates are not verified.'),
  mockCase(3, 'python:S2245', 'src/jitter.py', 4, 'Pseudorandom number generator.'),
];

const reply = (value: unknown) => (): string => JSON.stringify(value);

/** The canned ruling for a file; any other file is UNSURE. */
const MOCK_RULINGS = [
  { file: 'src/fetch.py', verdict: 'EXPLOITABLE', pattern: 'http-external', confidence: 0.9 },
  { file: 'src/cache.py', verdict: 'SAFE', pattern: 'md5-cache-key', confidence: 0.9 },
];
const MOCK_UNSURE = { verdict: 'UNSURE', pattern: 'random-non-security', confidence: 0.5 };

function judgeReply(prompt: string): string {
  const found = MOCK_RULINGS.find((r) => prompt.includes(r.file));
  const { verdict, pattern, confidence } = found ?? MOCK_UNSURE;
  return JSON.stringify({
    verdict,
    pattern,
    confidence,
    reasoning: `mock ruling: ${verdict}`,
    citedPrecedents: [],
  });
}

export const MOCK_SCRIPT: MockScript = {
  investigator: reply({
    enclosingFunction: null,
    callers: [],
    dataSources: [],
    codeContext: 'production',
    evidence: [{ kind: 'note', summary: 'mock investigation' }],
  }),
  prosecutor: (prompt) =>
    JSON.stringify(
      prompt.includes('src/fetch.py')
        ? {
            claims: ['mock prosecution'],
            evidenceRefs: ['E1'],
            attackPath: 'mock: a network attacker reads it',
          }
        : {
            claims: [],
            evidenceRefs: [],
            attackPath: null,
            concedes: true,
            reason: 'mock: no attacker reaches it',
          },
    ),
  defender: reply({ claims: ['mock defense'], evidenceRefs: ['E1'] }),
  judge: judgeReply,
};

/** Every mock PR is open until merged; every mock quality gate passes. */
function mockVerifier(githubLog: string): CourtPorts['verifier'] {
  const isMerged = async (pr: number): Promise<boolean> =>
    (await readGithubLog(githubLog)).some((e) => e.op === 'merge' && e.pr === pr);
  return {
    projectKey: 'mock-project',
    sleep: () => Promise.resolve(),
    sonar: {
      prGateStatus: () => Promise.resolve('OK'),
      listPrIssues: () => Promise.resolve([]),
    },
    gh: {
      prState: async (pr) => ((await isMerged(pr)) ? 'merged' : 'open'),
      mergeSquash: async (pr) => {
        await appendGithubLog(githubLog, { op: 'merge', pr });
        return 'merged';
      },
    },
  };
}

/**
 * Opens the fixer's pull request on the mock GitHub. As the real fixer does, it looks for one on the
 * branch first; every create is logged, so a court that skips the look shows up as a second PR.
 */
function recordingFix(fix: CourtPorts['fix'], githubLog: string): CourtPorts['fix'] {
  return async (input, context) => {
    const attempt = await fix(input, context);
    const { prNumber: pr, branch } = attempt;
    const known = await readGithubLog(githubLog);
    if (pr !== undefined && !known.some((e) => e.op === 'open' && e.branch === branch)) {
      await appendGithubLog(githubLog, { op: 'open', pr, branch, caseId: input.case.id });
    }
    return attempt;
  };
}

/** Makes `call` take `ms` before its effect and `ms` after it, before anyone records the result. */
function slow<A extends unknown[], R>(
  ms: number,
  call: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  if (ms === 0) return call;
  return async (...args) => {
    await pause(ms);
    const result = await call(...args);
    await pause(ms);
    return result;
  };
}

/** The same ports, as slow as `ms` makes them: the window in which a kill lands mid-step. */
function delayed(ports: CourtPorts, ms: number): CourtPorts {
  const { precedents, verifier } = ports;
  return {
    docket: slow(ms, ports.docket),
    createAgents: (log, onMoreEvidence, availability) => {
      const agents = ports.createAgents(log, onMoreEvidence, availability);
      return {
        investigate: slow(ms, (courtCase) => agents.investigate(courtCase)),
        prosecute: slow(ms, (file) => agents.prosecute(file)),
        defend: slow(ms, (file) => agents.defend(file)),
        judge: slow(ms, (...args) => agents.judge(...args)),
      };
    },
    precedents: {
      findSimilar: slow(ms, (query) => precedents.findSimilar(query)),
      record: slow(ms, (ruling, subject) => precedents.record(ruling, subject)),
      ruledCaseIds: slow(ms, () => precedents.ruledCaseIds()),
    },
    fix: slow(ms, ports.fix),
    verifier: {
      ...verifier,
      sonar: {
        prGateStatus: slow(ms, (key, pr) => verifier.sonar.prGateStatus(key, pr)),
        listPrIssues: slow(ms, (key, pr) => verifier.sonar.listPrIssues(key, pr)),
      },
      gh: {
        prState: slow(ms, (pr) => verifier.gh.prState(pr)),
        mergeSquash: slow(ms, (pr) => verifier.gh.mergeSquash(pr)),
      },
    },
  };
}

/** Where a mock run rooted at `root` keeps its checkpoints and what the mocks were asked to do. */
export const mockStoreRoot = (root: string): string => join(root, 'store');
export const mockGithubLog = (root: string): string => join(root, 'github.jsonl');
export const mockCallLog = (root: string): string => join(root, 'calls.jsonl');

/** Ports of one mock run; everything it writes is under `root`. */
export async function createMockRunPorts(
  root: string,
  { delayMs = 0 }: { readonly delayMs?: number } = {},
): Promise<{ ports: CourtPorts; storeRoot: string }> {
  const repoDir = join(root, 'repo');
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(repoDir, path)), { recursive: true });
    await writeFile(join(repoDir, path), content);
  }
  const storeRoot = mockStoreRoot(root);
  const config = mockModelConfig();
  const repo = createRepoReader(repoDir);
  const ports: CourtPorts = {
    docket: () => Promise.resolve([...MOCK_DOCKET]),
    createAgents: (log, onMoreEvidence, availability) =>
      createCourtAgents({
        repo,
        log,
        onMoreEvidence,
        availability,
        createModel: (role) => createModel(role, config, { mockScript: MOCK_SCRIPT }),
      }),
    precedents: new PrecedentMemory({ storePath: join(root, 'precedents', 'precedents.json') }),
    fix: recordingFix(
      createFixPort({ repoDir, mode: 'mock', env: {} }, { rootDir: storeRoot }),
      mockGithubLog(root),
    ),
    verifier: mockVerifier(mockGithubLog(root)),
  };
  const recorded = recordCalls(ports, mockCallLog(root), {
    ofRule: (rule) => MOCK_DOCKET.find((c) => c.rule === rule)?.id,
    ofPr: async (pr) =>
      (await readGithubLog(mockGithubLog(root))).flatMap((e) =>
        e.op === 'open' && e.pr === pr ? [e.caseId] : [],
      )[0],
  });
  return { ports: delayed(recorded, delayMs), storeRoot };
}
