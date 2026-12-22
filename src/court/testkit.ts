/** Test helpers: a court with every external call faked, whose side effects are counted. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CaseStep, CourtEvent, FixAttempt } from '../contracts/index.js';
import { findRunDir, readEvents } from '../log/index.js';
import { PrecedentMemory } from '../precedents/index.js';
import { createMockRunPorts, MOCK_DOCKET } from './mockPorts.js';
import { runNight, type NightOptions, type NightResult } from './nightWorkflow.js';
import { readLatestRun } from './runs.js';
import { CourtKilled, type CourtPorts } from './types.js';

/** What the outside world saw, across every process of a test. */
export interface Outside {
  /** PR numbers opened by the fixer, one per distinct case and attempt. */
  readonly prs: Set<number>;
  readonly merges: number[];
  fixCalls: number;
  docketCalls: number;
}

export interface World {
  readonly root: string;
  readonly outside: Outside;
  /** One court process: resumes the latest run unless `fresh`. */
  night(options?: Partial<NightOptions>): Promise<NightResult>;
  /** The ports the next process gets, for tests that break one of them. */
  tweak: (ports: CourtPorts) => CourtPorts;
  events(): Promise<CourtEvent[]>;
  precedents(): PrecedentMemory;
}

export async function makeWorld(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'nc-court-'));
  const runsRoot = join(root, 'runs');
  const outside: Outside = { prs: new Set(), merges: [], fixCalls: 0, docketCalls: 0 };
  const shared = join(root, 'state');
  const precedentsPath = join(shared, 'precedents', 'precedents.json');

  const world: World = {
    root,
    outside,
    tweak: (ports) => ports,
    night: (options = {}) =>
      runNight({
        runsRoot,
        fresh: false,
        mock: true,
        open: async () => {
          const { ports, storeRoot } = await createMockRunPorts(shared);
          return { ports: world.tweak(instrument(ports, outside)), storeRoot };
        },
        ...options,
      }),
    async events() {
      const latest = await readLatestRun(runsRoot);
      const dir = latest && (await findRunDir(runsRoot, latest.runId));
      return dir ? readEvents(dir) : [];
    },
    precedents: () => new PrecedentMemory({ storePath: precedentsPath }),
  };
  return world;
}

/** Counts side effects; GitHub's merged state is shared by every process, as the real one is. */
function instrument(ports: CourtPorts, outside: Outside): CourtPorts {
  return {
    ...ports,
    docket: () => {
      outside.docketCalls += 1;
      return ports.docket();
    },
    fix: async (input, context): Promise<FixAttempt> => {
      outside.fixCalls += 1;
      const result = await ports.fix(input, context);
      if (result.prNumber !== undefined) outside.prs.add(result.prNumber);
      return result;
    },
    verifier: {
      ...ports.verifier,
      gh: {
        prState: (pr) => Promise.resolve(outside.merges.includes(pr) ? 'merged' : 'open'),
        mergeSquash: (pr) => {
          outside.merges.push(pr);
          return Promise.resolve('merged');
        },
      },
    },
  };
}

/** A boundary that kills the court when it reaches the given point. */
export function killAt(
  caseNumber: number,
  step: CaseStep,
  phase: 'effect' | 'checkpoint',
): NonNullable<NightOptions['boundary']> {
  const target = MOCK_DOCKET[caseNumber - 1]?.id;
  return (caseId, atStep, atPhase) => {
    if (caseId === target && atStep === step && atPhase === phase) throw new CourtKilled();
  };
}
