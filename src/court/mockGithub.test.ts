import { appendFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendGithubLog, readGithubLog } from './mockGithub.js';
import { readCallLog } from './mockCalls.js';
import { createMockRunPorts, mockCallLog, mockGithubLog } from './mockPorts.js';

const scratch = () => mkdtemp(join(tmpdir(), 'nc-gh-'));

describe('mock GitHub', () => {
  it('skips a line cut short and keeps what follows', async () => {
    const path = join(await scratch(), 'deep', 'github.jsonl');
    await expect(readGithubLog(path)).resolves.toEqual([]);
    await appendGithubLog(path, { op: 'merge', pr: 1 });
    await appendFile(path, '{"op":"mer');
    await appendGithubLog(path, { op: 'merge', pr: 2 });
    await expect(readGithubLog(path)).resolves.toEqual([
      { op: 'merge', pr: 1 },
      { op: 'merge', pr: 2 },
    ]);
  });

  it('does not hide other read errors', async () => {
    await expect(readGithubLog(await scratch())).rejects.toThrow('EISDIR');
  });

  it('remembers a merge in the next court process, even when slowed down', async () => {
    const root = await scratch();
    const first = await createMockRunPorts(root, { delayMs: 1 });
    await expect(first.ports.verifier.gh.mergeSquash(7)).resolves.toBe('merged');
    await expect(first.ports.docket()).resolves.toHaveLength(3);
    const second = await createMockRunPorts(root);
    await expect(second.ports.verifier.gh.prState(7)).resolves.toBe('merged');
    await expect(second.ports.verifier.gh.prState(8)).resolves.toBe('open');
    await expect(readGithubLog(mockGithubLog(root))).resolves.toHaveLength(1);
    await expect(readCallLog(mockCallLog(root))).resolves.toEqual([
      { op: 'mergeSquash' },
      { op: 'docket' },
      { op: 'prState' },
      { op: 'prState' },
    ]);
  });
});
