import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createMockRunPorts,
  mockCallLog,
  mockGithubLog,
  mockStoreRoot,
  readCallLog,
  readGithubLog,
  readLatestRun,
  runNight,
} from '../court/index.js';
import { findRunDir, readEvents } from '../log/index.js';
import { callKey } from './checks.js';
import { settledCalls } from './settled.js';

describe('settledCalls', () => {
  it('counts every call of a finished night as settled, and none without its results', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nc-settled-'));
    const runsRoot = join(root, 'runs');
    const mockRoot = join(root, 'mock');
    await runNight({ runsRoot, fresh: true, mock: true, open: () => createMockRunPorts(mockRoot) });
    const runId = (await readLatestRun(runsRoot))?.runId ?? '';
    const record = {
      events: await readEvents((await findRunDir(runsRoot, runId)) ?? ''),
      github: await readGithubLog(mockGithubLog(mockRoot)),
      calls: await readCallLog(mockCallLog(mockRoot)),
    };

    const all = new Set(record.calls.map(callKey));
    expect(all).toContain('fix case-MOCK2 1');
    expect(all).toContain('mergeSquash case-MOCK2');
    await expect(settledCalls(mockStoreRoot(mockRoot), runId, record)).resolves.toEqual(all);

    const nothing = { ...record, events: [], github: [] };
    await expect(settledCalls(join(root, 'empty'), runId, nothing)).resolves.toEqual(new Set());
  });
});
