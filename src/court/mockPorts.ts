/**
 * `--mock-models`: a three-case docket over a tiny generated repository, scripted models and fake
 * GitHub/SonarQube. No network, no key, and nothing is written to any real repository.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createCourtAgents, createRepoReader } from '../agents/index.js';
import type { Case } from '../contracts/index.js';
import { createModel, mockModelConfig, type MockScript } from '../models/index.js';
import { PrecedentMemory } from '../precedents/index.js';
import { createFixPort } from './fixPort.js';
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
    JSON.stringify({
      claims: ['mock prosecution'],
      evidenceRefs: ['E1'],
      attackPath: prompt.includes('src/fetch.py') ? 'mock: a network attacker reads it' : null,
    }),
  defender: reply({ claims: ['mock defense'], evidenceRefs: ['E1'] }),
  judge: judgeReply,
};

/** Every mock PR is open until merged; every mock quality gate passes. */
function mockVerifier(): CourtPorts['verifier'] {
  const merged = new Set<number>();
  return {
    projectKey: 'mock-project',
    sleep: () => Promise.resolve(),
    sonar: {
      prGateStatus: () => Promise.resolve('OK'),
      listPrIssues: () => Promise.resolve([]),
    },
    gh: {
      prState: (pr) => Promise.resolve(merged.has(pr) ? 'merged' : 'open'),
      mergeSquash: (pr) => {
        merged.add(pr);
        return Promise.resolve('merged');
      },
    },
  };
}

/** Ports of one mock run; everything it writes is under `root`. */
export async function createMockRunPorts(
  root: string,
): Promise<{ ports: CourtPorts; storeRoot: string }> {
  const repoDir = join(root, 'repo');
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(repoDir, path)), { recursive: true });
    await writeFile(join(repoDir, path), content);
  }
  const storeRoot = join(root, 'store');
  const config = mockModelConfig();
  const repo = createRepoReader(repoDir);
  const ports: CourtPorts = {
    docket: () => Promise.resolve([...MOCK_DOCKET]),
    createAgents: (log, onMoreEvidence) =>
      createCourtAgents({
        repo,
        log,
        onMoreEvidence,
        createModel: (role) => createModel(role, config, { mockScript: MOCK_SCRIPT }),
      }),
    precedents: new PrecedentMemory({ storePath: join(root, 'precedents', 'precedents.json') }),
    fix: createFixPort({ repoDir, mode: 'mock', env: {} }, { rootDir: storeRoot }),
    verifier: mockVerifier(),
  };
  return { ports, storeRoot };
}
