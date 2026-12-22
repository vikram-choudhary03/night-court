import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ruling } from '../contracts/index.js';
import { mockRunStore, openRunPorts } from './openPorts.js';

const manifest = (mock: boolean) => ({
  runId: 'court-open',
  mock,
  createdAt: '2026-12-22T00:00:00Z',
});

describe('openRunPorts', () => {
  it('keeps a mock run under its own directory', async () => {
    const mockRoot = await mkdtemp(join(tmpdir(), 'nc-open-'));
    const { storeRoot } = await openRunPorts({ mockRoot, env: {} })(manifest(true));
    expect(storeRoot).toBe(join(mockRoot, 'court-open', 'store'));
  });

  it('keeps the same pull request across a mock appeal, as a real appeal does', async () => {
    const mockRoot = await mkdtemp(join(tmpdir(), 'nc-open-'));
    const { ports } = await openRunPorts({ mockRoot, env: {} })(manifest(true));
    const [courtCase] = await ports.docket();
    if (courtCase === undefined) throw new Error('empty mock docket');
    const ruling = {
      caseId: courtCase.id,
      verdict: 'EXPLOITABLE' as const,
      confidence: 0.9,
      reasoning: 'reachable',
      pattern: 'md5-cache-key' as const,
      citedPrecedents: [],
    } satisfies Ruling;
    const context = { runId: 'court-open', caseId: courtCase.id, log: async () => undefined };
    const first = await ports.fix({ case: courtCase, ruling, attempt: 1 }, context);
    const appeal = await ports.fix(
      { case: courtCase, ruling, attempt: 2, appealEvidence: 'gate failed' },
      context,
    );
    expect(appeal).toMatchObject({ attempt: 2, prNumber: first.prNumber });
  });

  it('knows a mock run by the directory it wrote', async () => {
    const mockRoot = await mkdtemp(join(tmpdir(), 'nc-open-'));
    const env = { NIGHT_COURT_MOCK_DIR: mockRoot };
    expect(mockRunStore('court-open', env)).toBeUndefined();
    await openRunPorts({ env })(manifest(true));
    expect(mockRunStore('court-open', env)).toBe(join(mockRoot, 'court-open', 'store'));
  });

  it('asks for the real configuration on a real run', async () => {
    const open = openRunPorts({ mockRoot: tmpdir(), env: {} });
    await expect(open(manifest(false))).rejects.toThrow('A real court run needs more');
  });
});
