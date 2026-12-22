import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openRunPorts } from './openPorts.js';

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

  it('asks for the real configuration on a real run', async () => {
    const open = openRunPorts({ mockRoot: tmpdir(), env: {} });
    await expect(open(manifest(false))).rejects.toThrow('A real court run needs more');
  });
});
