/**
 * Spike 5: a shell command as a subagent, with a 15-minute timeout, a hidden host environment, an
 * explicitly passed key and the task on stdin.
 *
 *   npx tsx spikes/omega/shell-worker.ts
 *
 * The worker is a harmless node one-liner that reads its task from stdin and reports which variables
 * it can see (names and booleans only, never values). It runs twice: once through
 * `CommandSubagentRunner.run`, once through `SubagentSupervisor.start` + `wait`.
 */
import {
  CommandSubagentRunner,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
  type SubagentRunInput,
} from '@future-agi/omega-core';
import { z } from 'zod';
import { spikeDataDir } from './models.js';

const anthropicKey = process.env['ANTHROPIC_API_KEY'] || undefined;

const TIMEOUT_MS = 900_000;
const dir = spikeDataDir('shell-worker', { reset: true });

// A host variable the worker must NOT see (inheritEnv: false hides it).
process.env['SPIKE_HOST_ONLY'] = 'host-only-value';

const WORKER_SCRIPT = [
  "let task = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (c) => { task += c; });",
  "process.stdin.on('end', () => {",
  '  const e = process.env;',
  '  console.log(JSON.stringify({',
  '    task: task.trim(),',
  "    sawExplicitVar: e.SPIKE_EXPLICIT === 'passed-explicitly',",
  "    sawHostOnlyVar: 'SPIKE_HOST_ONLY' in e,",
  "    sawAnthropicKey: typeof e.ANTHROPIC_API_KEY === 'string' && e.ANTHROPIC_API_KEY.length > 0,",
  '    envNames: Object.keys(e).sort(),',
  '  }));',
  '});',
].join('\n');

const WorkerReportSchema = z.object({
  task: z.string(),
  sawExplicitVar: z.boolean(),
  sawHostOnlyVar: z.boolean(),
  sawAnthropicKey: z.boolean(),
  envNames: z.array(z.string()),
});

const profile = createShellSubagentProfile({
  id: 'stdin-reporter',
  name: 'stdin reporter',
  command: process.execPath,
  args: ['-e', WORKER_SCRIPT],
  timeoutMs: TIMEOUT_MS,
  description: 'Harmless stand-in for a coding CLI worker.',
});

// Explicit env: only what we pass reaches the worker. The key is copied from process.env at call
// time when it is set; it is never written to disk or printed.
const explicitEnv: Record<string, string> = { SPIKE_EXPLICIT: 'passed-explicitly' };
if (anthropicKey !== undefined) {
  explicitEnv['ANTHROPIC_API_KEY'] = anthropicKey;
}

function sandbox(policyTimeoutMs: number | undefined): LocalSandbox {
  return new LocalSandbox({
    mode: 'local',
    root: dir,
    inheritEnv: false,
    ...(policyTimeoutMs === undefined ? {} : { timeoutMs: policyTimeoutMs }),
  });
}

function input(box: LocalSandbox, task: string): SubagentRunInput {
  return { task, profile, sandbox: box, stdin: task, timeoutMs: TIMEOUT_MS, env: explicitEnv };
}

function describe(
  label: string,
  result: {
    readonly status: string;
    readonly exitCode: number;
    readonly timeoutMs: number;
    readonly stdout: string;
    readonly stderr: string;
  },
): void {
  console.log(
    `${label}: status=${result.status} exitCode=${result.exitCode} effective timeoutMs=${result.timeoutMs}`,
  );
  if (result.status !== 'succeeded') {
    console.log(`  stderr: ${result.stderr.slice(0, 400)}`);
    return;
  }
  const report = WorkerReportSchema.parse(JSON.parse(result.stdout.trim()));
  console.log(`  task read from stdin: ${JSON.stringify(report.task)}`);
  console.log(
    `  sees SPIKE_EXPLICIT=${report.sawExplicitVar} SPIKE_HOST_ONLY=${report.sawHostOnlyVar} ` +
      `ANTHROPIC_API_KEY=${report.sawAnthropicKey} (key set in parent: ${anthropicKey !== undefined})`,
  );
  console.log(`  env names visible: ${report.envNames.join(', ')}`);
}

const runner = new CommandSubagentRunner({ defaultTimeoutMs: TIMEOUT_MS });
console.log(`[shell-worker] no model; runner.defaultTimeoutMs=${runner.defaultTimeoutMs}`);

// A. CommandSubagentRunner with a sandbox that sets no timeout of its own.
const a = await runner.run(
  input(sandbox(undefined), 'Judge case AZ-0004 (runner, default sandbox).'),
);
describe('A. runner.run, LocalSandbox without timeoutMs', a);

// B. The same with the sandbox policy timeout raised to match.
const b = await runner.run(
  input(sandbox(TIMEOUT_MS), 'Judge case AZ-0005 (runner, sandbox 900000).'),
);
describe('B. runner.run, LocalSandbox timeoutMs=900000', b);

// C. SubagentSupervisor: start returns a session record at once, wait settles it.
const supervisor = new SubagentSupervisor({ runner });
try {
  const started = await supervisor.start(
    input(sandbox(TIMEOUT_MS), 'Judge case AZ-0006 (supervisor).'),
  );
  console.log(
    `C. supervisor.start -> session ${started.id} status=${started.status} budget.maxDurationMs=${started.budget.maxDurationMs}`,
  );
  const finished = await supervisor.wait(started.id);
  console.log(`   supervisor.wait -> status=${finished.status}`);
  if (finished.result !== undefined) describe('   result', finished.result);
} finally {
  supervisor.dispose();
}

// D. Proof that the timeout is enforced: a 1.5 s limit on a worker that sleeps 10 s.
const sleeper = createShellSubagentProfile({
  id: 'sleeper',
  command: process.execPath,
  args: ['-e', 'setTimeout(() => {}, 10000);'],
});
const startedAt = Date.now();
const d = await runner.run({
  task: 'sleep',
  profile: sleeper,
  sandbox: sandbox(TIMEOUT_MS),
  timeoutMs: 1500,
});
console.log(
  `D. timeout probe (timeoutMs=1500, worker sleeps 10 s): status=${d.status} timedOut=${d.timedOut} after ${Date.now() - startedAt} ms`,
);
