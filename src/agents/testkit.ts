/** Test helpers: a small target repository and a scripted court. */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ModelRequest } from '@future-agi/omega-core';
import type { Case, CaseFile } from '../contracts/index.js';
import type { CourtEventInput } from '../log/index.js';
import { createMockModel, type MockReply, type MockScript } from '../models/index.js';
import type { ModelFactory } from './run.js';

export const CACHE_PY = [
  'import hashlib',
  '',
  'def cache_key(url):',
  '    return hashlib.md5(url.encode()).hexdigest()',
  '',
  'def fetch(url):',
  '    return cache_key(url)',
].join('\n');

const DEFAULT_FILES: Readonly<Record<string, string>> = { 'src/cache.py': CACHE_PY };

export async function tempRepo(files = DEFAULT_FILES): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'nc-agents-'));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

export const CASE: Case = {
  id: 'case-AZ1',
  sonarIssueKey: 'AZ1',
  rule: 'python:S4790',
  severity: 'MEDIUM',
  file: 'src/cache.py',
  line: 4,
  message: 'Make sure this weak hash algorithm is not used in a sensitive context.',
  tags: [],
  status: 'open',
};

export const CASE_FILE: CaseFile = {
  caseId: CASE.id,
  flaggedCode: { file: 'src/cache.py', startLine: 1, endLine: 7, snippet: CACHE_PY },
  callers: [],
  dataSources: ['url argument'],
  codeContext: 'production',
  ruleDescription: 'Weak hashes are sensitive.',
  evidence: [
    { id: 'E1', kind: 'code', summary: 'Flagged code' },
    { id: 'rule:python:S4790', kind: 'rule', summary: 'SonarQube rule python:S4790' },
    { id: 'sonar', kind: 'sonar_issue', summary: 'MEDIUM: weak hash' },
  ],
};

export interface Recorded {
  readonly events: CourtEventInput[];
  readonly prompts: string[];
  readonly requests: ModelRequest[];
  readonly factory: ModelFactory;
  log(event: CourtEventInput): void;
}

/** Each role answers from its own queue; the last reply repeats. */
export function scripted(
  replies: Readonly<
    Partial<Record<'investigator' | 'prosecutor' | 'defender' | 'judge', readonly MockReply[]>>
  >,
): Recorded {
  const events: CourtEventInput[] = [];
  const prompts: string[] = [];
  const requests: ModelRequest[] = [];
  const script: Record<string, NonNullable<MockScript['judge']>> = {};
  for (const [role, queue] of Object.entries(replies)) {
    let next = 0;
    script[role] = (prompt, request) => {
      prompts.push(prompt);
      requests.push(request);
      const reply = queue[Math.min(next, queue.length - 1)] ?? '';
      next += 1;
      return reply;
    };
  }
  return {
    events,
    prompts,
    requests,
    factory: (role) => createMockModel(script, role),
    log: (event) => void events.push(event),
  };
}

export function handoffReply(reason: string): MockReply {
  return {
    content: '',
    toolCalls: [{ id: 'h1', name: 'omega_handoff', arguments: { agent: 'investigator', reason } }],
  };
}

export const json = (value: unknown): string => JSON.stringify(value);

export const INVESTIGATION = {
  enclosingFunction: 'cache_key',
  callers: [{ file: 'src/cache.py', startLine: 7, endLine: 7 }],
  dataSources: ['url passed to fetch'],
  codeContext: 'production',
  evidence: [
    {
      kind: 'caller',
      summary: 'fetch calls cache_key',
      file: 'src/cache.py',
      startLine: 7,
      endLine: 7,
    },
  ],
};

export const PROSECUTION = {
  claims: ['MD5 collides'],
  evidenceRefs: ['E1'],
  attackPath: 'attacker picks two URLs with one cache key',
};

export const DEFENSE = { claims: ['only a cache key'], evidenceRefs: ['E1'] };

export const RULING = {
  verdict: 'SAFE',
  pattern: 'md5-cache-key',
  confidence: 0.9,
  reasoning: 'The hash only names cache entries.',
  citedPrecedents: [] as string[],
};
