import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadModelConfig } from '../models/index.js';

export const OMEGA_CHECK_SPIKES = [
  'spikes/omega/handoff.ts',
  'spikes/omega/parallel-branch.ts',
] as const;

export interface OmegaCheckDeps {
  readonly env?: NodeJS.ProcessEnv;
  /** Runs one spike and resolves to its exit code. */
  readonly run?: (script: string, env: NodeJS.ProcessEnv) => Promise<number>;
  readonly err?: (text: string) => void;
}

function runSpike(script: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script], { env, stdio: 'inherit' });
    child.once('error', fail);
    child.once('close', (code) => done(code ?? 1));
  });
}

/** `npm run omega-check`: the Omega handoff and parallel spikes on the configured real model. */
export async function omegaCheckMain(deps: OmegaCheckDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const err = deps.err ?? ((text: string) => console.error(text));
  try {
    if (loadModelConfig(env).provider === 'mock') {
      throw new Error('MODEL_PROVIDER is mock; set a real provider');
    }
  } catch (error) {
    err(`omega-check: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  for (const script of OMEGA_CHECK_SPIKES) {
    const code = await (deps.run ?? runSpike)(script, env);
    if (code !== 0) return code;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await omegaCheckMain();
}
