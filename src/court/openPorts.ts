/** Builds the ports of a run from its manifest. The CLI and the MCP server open runs the same way. */
import { join } from 'node:path';
import { createMockRunPorts } from './mockPorts.js';
import type { NightOptions } from './nightWorkflow.js';
import { createRealRunPorts } from './realPorts.js';

/** Root of everything a mock run writes besides its event log. */
export const MOCK_ROOT = join('.omega', 'mock');

export interface OpenPortsOptions {
  readonly mockRoot: string;
  readonly env: NodeJS.ProcessEnv;
}

export function openRunPorts({ mockRoot, env }: OpenPortsOptions): NightOptions['open'] {
  return async (manifest) =>
    manifest.mock
      ? createMockRunPorts(join(mockRoot, manifest.runId))
      : createRealRunPorts({ runId: manifest.runId, env });
}
