/** Builds the ports of a run from its manifest. The CLI and the MCP server open runs the same way. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { createMockRunPorts, mockStoreRoot } from './mockPorts.js';
import type { NightOptions } from './nightWorkflow.js';
import { createRealRunPorts } from './realPorts.js';

/** Root of everything a mock run writes besides its event log. */
export const MOCK_ROOT = join('.omega', 'mock');

/** Knobs of mock runs, for the pull-the-plug test. */
const MockEnvSchema = z.object({
  NIGHT_COURT_MOCK_DIR: z.string().min(1).optional(),
  NIGHT_COURT_MOCK_DELAY_MS: z.coerce.number().int().nonnegative().max(60_000).optional(),
});

export interface OpenPortsOptions {
  /** Wins over NIGHT_COURT_MOCK_DIR; default MOCK_ROOT. */
  readonly mockRoot?: string | undefined;
  readonly env: NodeJS.ProcessEnv;
}

export function openRunPorts({ mockRoot, env }: OpenPortsOptions): NightOptions['open'] {
  return async (manifest) => {
    if (!manifest.mock) return createRealRunPorts({ runId: manifest.runId, env });
    const mockEnv = MockEnvSchema.parse(env);
    const root = mockRoot ?? mockEnv.NIGHT_COURT_MOCK_DIR ?? MOCK_ROOT;
    return createMockRunPorts(join(root, manifest.runId), {
      delayMs: mockEnv.NIGHT_COURT_MOCK_DELAY_MS ?? 0,
    });
  };
}

/** The case store of a run if it was a mock run; `undefined` for a real one. */
export function mockRunStore(runId: string, env: NodeJS.ProcessEnv): string | undefined {
  const root = join(MockEnvSchema.parse(env).NIGHT_COURT_MOCK_DIR ?? MOCK_ROOT, runId);
  return existsSync(root) ? mockStoreRoot(root) : undefined;
}
