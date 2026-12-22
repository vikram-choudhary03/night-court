/** Usage: TARGET_REPO_DIR=<checkout> ANTHROPIC_API_KEY=... npm run sample-case */
import { runSampleCase } from '../src/agents/sample.js';

try {
  const { outFile, ruling } = await runSampleCase();
  process.stdout.write(`${ruling.verdict} (${ruling.pattern}); transcript: ${outFile}\n`);
} catch (error) {
  process.stderr.write(`sample-case failed: ${error instanceof Error ? error.message : error}\n`);
  process.exitCode = 1;
}
