import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createDocketIssue, ReportSchema } from '../reporter/index.js';
import { runCommand, settings, SHARED_OPTIONS, type DocketCliDeps } from './docket-env.js';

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
    const { issue, created } = await createDocketIssue(github, report, { sonarProject, author });
    out(`${created ? 'Opened' : 'Already open:'} ${repo}#${issue.number}`);
    return 0;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await docketMain(process.argv.slice(2));
}
