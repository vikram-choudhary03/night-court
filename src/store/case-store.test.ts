import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Argument, Case, CaseFile, FixAttempt, Ruling } from '../contracts/index.js';
import { CaseStore, type CorruptFile } from './index.js';

const RUN = 'run-1';

const theCase: Case = {
  id: 'case-17',
  sonarIssueKey: 'AZ-issue-17',
  rule: 'python:S4790',
  severity: 'MEDIUM',
  file: 'src/streamlink/utils/cache.py',
  line: 42,
  message: 'Make sure this weak hash algorithm is not used in a sensitive context here.',
  tags: ['former-hotspot'],
  status: 'in_progress',
};

const caseFile: CaseFile = {
  caseId: 'case-17',
  flaggedCode: { file: theCase.file, startLine: 42, endLine: 42, snippet: 'md5(key)' },
  callers: [],
  dataSources: ['cache key'],
  codeContext: 'production',
  ruleDescription: 'Weak hashing',
  evidence: [{ id: 'ev-1', kind: 'code', summary: 'md5 of a cache key' }],
};

const prosecution: Argument = {
  caseId: 'case-17',
  side: 'prosecution',
  claims: ['md5 is weak'],
  evidenceRefs: ['ev-1'],
};

const defense: Argument = {
  caseId: 'case-17',
  side: 'defense',
  claims: ['only a cache key'],
  evidenceRefs: ['ev-1'],
};

const ruling: Ruling = {
  caseId: 'case-17',
  verdict: 'SAFE',
  pattern: 'md5-cache-key',
  confidence: 0.9,
  reasoning: 'Not used for security.',
  citedPrecedents: [],
};

function fix(attempt: number, patch: Partial<FixAttempt> = {}): FixAttempt {
  return { attempt, branch: `fix/case-17-${attempt}`, outcome: 'pending', ...patch };
}

let root: string;
let corrupt: CorruptFile[];
let store: CaseStore;

function caseDir(caseId = 'case-17'): string {
  return join(root, RUN, 'cases', caseId);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nc-store-case-'));
  corrupt = [];
  store = new CaseStore({ rootDir: root, onCorrupt: (issue) => corrupt.push(issue) });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('CaseStore round trips', () => {
  it('stores every work product of a case and reads it back after a restart', async () => {
    await store.saveCase(RUN, theCase);
    await store.saveCaseFile(RUN, caseFile);
    await store.saveArgument(RUN, defense);
    await store.saveArgument(RUN, prosecution);
    await store.saveRuling(RUN, ruling);
    await store.saveFixAttempt(RUN, 'case-17', fix(1, { outcome: 'failed', prNumber: 7 }));

    const restarted = new CaseStore({ rootDir: root });
    expect(await restarted.listCaseIds(RUN)).toEqual(['case-17']);
    expect(await restarted.loadCase(RUN, 'case-17')).toEqual(theCase);
    expect(await restarted.loadCaseFile(RUN, 'case-17')).toEqual(caseFile);
    expect(await restarted.loadArguments(RUN, 'case-17')).toEqual([prosecution, defense]);
    expect(await restarted.loadRuling(RUN, 'case-17')).toEqual(ruling);
    expect(await restarted.loadFixAttempts(RUN, 'case-17')).toEqual([
      fix(1, { outcome: 'failed', prNumber: 7 }),
    ]);
  });

  it('reads nothing for a case that was never stored', async () => {
    expect(await store.loadCase(RUN, 'case-404')).toBeUndefined();
    expect(await store.loadCaseFile(RUN, 'case-404')).toBeUndefined();
    expect(await store.loadArguments(RUN, 'case-404')).toEqual([]);
    expect(await store.loadRuling(RUN, 'case-404')).toBeUndefined();
    expect(await store.loadFixAttempts(RUN, 'case-404')).toEqual([]);
    expect(await store.listCaseIds(RUN)).toEqual([]);
    expect(corrupt).toEqual([]);
  });

  it('keeps runs apart', async () => {
    await store.saveCase('run-a', theCase);
    expect(await store.loadCase('run-b', 'case-17')).toBeUndefined();
  });

  it('replaces a side argument and the ruling on a repeated save', async () => {
    await store.saveArgument(RUN, prosecution);
    await store.saveArgument(RUN, { ...prosecution, claims: ['revised'] });
    await store.saveRuling(RUN, ruling);
    await store.saveRuling(RUN, { ...ruling, verdict: 'UNSURE' });

    expect(await store.loadArguments(RUN, 'case-17')).toEqual([
      { ...prosecution, claims: ['revised'] },
    ]);
    expect((await store.loadRuling(RUN, 'case-17'))?.verdict).toBe('UNSURE');
  });

  it('keeps every fix attempt in order and overwrites a re-saved attempt', async () => {
    await store.saveFixAttempt(RUN, 'case-17', fix(10));
    await store.saveFixAttempt(RUN, 'case-17', fix(2));
    await store.saveFixAttempt(RUN, 'case-17', fix(1));
    await store.saveFixAttempt(RUN, 'case-17', fix(2, { outcome: 'passed' }));

    expect(await store.loadFixAttempts(RUN, 'case-17')).toEqual([
      fix(1),
      fix(2, { outcome: 'passed' }),
      fix(10),
    ]);
  });

  it('validates on write and writes nothing invalid', async () => {
    await expect(
      store.saveCase(RUN, { ...theCase, severity: 'CRITICAL' } as never),
    ).rejects.toThrow();
    await expect(store.saveFixAttempt(RUN, 'case-17', fix(0))).rejects.toThrow();
    await expect(store.saveArgument(RUN, { ...prosecution, claims: [] })).rejects.toThrow();
    expect(await store.listCaseIds(RUN)).toEqual([]);
  });
});

describe('CaseStore crash safety and corrupt files', () => {
  it('ignores temp files left by a crash', async () => {
    await store.saveFixAttempt(RUN, 'case-17', fix(1));
    await store.saveRuling(RUN, ruling);
    await writeFile(join(caseDir(), 'fix-attempts', '.attempt-2.json.dead.tmp'), '{"attem');
    await writeFile(
      join(caseDir(), '.ruling.json.dead.tmp'),
      JSON.stringify({ ...ruling, confidence: 0 }),
    );

    expect(await store.loadFixAttempts(RUN, 'case-17')).toEqual([fix(1)]);
    expect(await store.loadRuling(RUN, 'case-17')).toEqual(ruling);
    expect(corrupt).toEqual([]);
  });

  it('leaves valid files after concurrent saves of the same case', async () => {
    const rulings = Array.from({ length: 20 }, (_, i) => ({ ...ruling, confidence: i / 20 }));
    await Promise.all([
      ...rulings.map((r) => store.saveRuling(RUN, r)),
      ...[1, 2, 3].map((n) => store.saveFixAttempt(RUN, 'case-17', fix(n))),
    ]);

    expect(rulings).toContainEqual(await store.loadRuling(RUN, 'case-17'));
    expect(await store.loadFixAttempts(RUN, 'case-17')).toHaveLength(3);
    expect((await readdir(caseDir())).sort()).toEqual(['fix-attempts', 'ruling.json']);
  });

  it.each([
    ['case.json', JSON.stringify({ ...theCase, id: 'case-99' }), 'loadCase'],
    ['case-file.json', '{"caseId":', 'loadCaseFile'],
    ['ruling.json', JSON.stringify({ ...ruling, confidence: 2 }), 'loadRuling'],
  ] as const)('treats a corrupt %s as absent and reports it', async (name, content, method) => {
    await mkdir(caseDir(), { recursive: true });
    await writeFile(join(caseDir(), name), content);

    expect(await store[method](RUN, 'case-17')).toBeUndefined();
    expect(corrupt).toMatchObject([{ path: join(caseDir(), name) }]);
  });

  it('drops an argument filed under the wrong side or case', async () => {
    await store.saveArgument(RUN, defense);
    await writeFile(join(caseDir(), 'argument-prosecution.json'), JSON.stringify(defense));

    expect(await store.loadArguments(RUN, 'case-17')).toEqual([defense]);
    expect(corrupt).toMatchObject([{ reason: 'mismatch' }]);
  });

  it('drops a fix attempt whose number does not match its file and ignores stray files', async () => {
    await store.saveFixAttempt(RUN, 'case-17', fix(1));
    const dir = join(caseDir(), 'fix-attempts');
    await writeFile(join(dir, 'attempt-2.json'), JSON.stringify(fix(3)));
    await writeFile(join(dir, 'attempt-0.json'), JSON.stringify(fix(1)));
    await writeFile(join(dir, 'notes.txt'), 'hi');

    expect(await store.loadFixAttempts(RUN, 'case-17')).toEqual([fix(1)]);
    expect(corrupt).toMatchObject([{ reason: 'mismatch', path: join(dir, 'attempt-2.json') }]);
  });
});
