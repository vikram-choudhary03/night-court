/** Usage: npm run pull-the-plug -- [--seeds <n>] [--delay <ms>]  (offline; mock models and GitHub) */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { pullThePlug, summaryTable } from '../src/chaos/harness.js';
import { killAll } from '../src/chaos/process.js';

const ArgsSchema = z.object({
  seeds: z.coerce.number().int().positive().max(1000).default(10),
  delay: z.coerce.number().int().nonnegative().max(10_000).default(60),
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    killAll();
    process.exit(130);
  });
}

try {
  const { values } = parseArgs({
    options: { seeds: { type: 'string' }, delay: { type: 'string' } },
  });
  const { seeds, delay } = ArgsSchema.parse(values);
  const results = await pullThePlug({
    repoDir: fileURLToPath(new URL('..', import.meta.url)),
    seeds: Array.from({ length: seeds }, (_, i) => i + 1),
    delayMs: delay,
    onResult: (r) =>
      process.stdout.write(`seed ${r.seed}: ${r.problems.length === 0 ? 'PASS' : 'FAIL'}\n`),
  });
  process.stdout.write(`\n${summaryTable(results)}\n`);
  process.exitCode = results.every((r) => r.problems.length === 0) ? 0 : 1;
} catch (error) {
  process.stderr.write(`pull-the-plug failed: ${error instanceof Error ? error.message : error}\n`);
  process.exitCode = 1;
} finally {
  killAll();
}
