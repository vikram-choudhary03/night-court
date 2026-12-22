import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createDocketIssue, ReportSchema } from '../reporter/index.js';
import { runCommand, settings, SHARED_OPTIONS, type DocketCliDeps } from './docket-env.js';

const ReceiptSchema = z.object({ id: z.string(), number: z.number().int().positive() });

async function readReceipt(path: string): Promise<z.infer<typeof ReceiptSchema> | undefined> {
  try {
    return ReceiptSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** `npm run docket -- --report site/<date>/report.json`: opens the night's docket issue once. */
export function docketMain(args: readonly string[], deps: DocketCliDeps = {}): Promise<number> {
  return runCommand(deps, async () => {
    const { values } = parseArgs({
      args: [...args],
      options: {
        ...SHARED_OPTIONS,
        report: { type: 'string' },
        'allow-sample': { type: 'boolean', default: false },
      },
    });
    if (values.report === undefined) throw new Error('--report <report.json> is required');
    const report = ReportSchema.parse(JSON.parse(await readFile(values.report, 'utf8')));
    if (report.sample && !values['allow-sample']) {
      throw new Error('this report is sample data; pass --allow-sample to publish it anyway');
    }
    const { github, author, sonarProject, repo, out } = settings(values, deps);
    // GitHub's issue list lags a few seconds behind a new issue, so a quick re-run cannot rely on
    // it: the number is also kept beside the report.
    const receiptPath = join(dirname(values.report), 'docket-issue.json');
    const id = `${repo} ${sonarProject} ${report.date}`;
    const receipt = await readReceipt(receiptPath);
    if (receipt?.id === id) {
      out(`Already open: ${repo}#${receipt.number}`);
      return 0;
    }
    const { issue, created } = await createDocketIssue(github, report, { sonarProject, author });
    await writeFile(receiptPath, `${JSON.stringify({ id, number: issue.number })}\n`, 'utf8');
    out(`${created ? 'Opened' : 'Already open:'} ${repo}#${issue.number}`);
    return 0;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await docketMain(process.argv.slice(2));
}
