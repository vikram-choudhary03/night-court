import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mockRunStore } from '../court/index.js';
import { findLatestRunDir, resolveRunsRoot } from '../log/index.js';
import {
  generateReport,
  loadFixtureInputs,
  loadPrecedents,
  loadRunInputs,
  reportDate,
  writeSiteIndex,
  type LinkOptions,
  type ReportInputs,
} from '../reporter/index.js';

export const REPORT_USAGE = `Usage: npm run report -- [options]

  (no flags)              report the latest run in runs/
  --fixture               report the committed sample run (marked as sample data)
  --fallback-fixture      use the sample run when runs/ holds no run
  --run <dir>             a run directory holding events.jsonl
  --store <dir>           case store root (default .omega/runs; a mock run's own)
  --precedents <file>     JSON array of precedents
  --out <dir>             site root (default site); the report goes to <out>/<date>/
  --repo <owner/name>     repository of the fix PRs
  --docket-repo <o/n>     repository of the docket issue
  --docket-issue <n>      number of the docket issue
  --sonar-project <key>   SonarQube Cloud project key`;

const OPTIONS = {
  fixture: { type: 'boolean', default: false },
  'fallback-fixture': { type: 'boolean', default: false },
  run: { type: 'string' },
  store: { type: 'string' },
  precedents: { type: 'string' },
  out: { type: 'string', default: 'site' },
  repo: { type: 'string' },
  'docket-repo': { type: 'string' },
  'docket-issue': { type: 'string' },
  'sonar-project': { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, strict: true, allowPositionals: false })
    .values;
}
type Values = ReturnType<typeof parse>;

function linkOptions(values: Values): LinkOptions {
  const issue = values['docket-issue'];
  return {
    repo: values.repo,
    docketRepo: values['docket-repo'],
    docketIssue: issue === undefined ? undefined : Number(issue),
    sonarProject: values['sonar-project'],
  };
}

async function inputsFor(values: Values): Promise<{ inputs: ReportInputs; sample: boolean }> {
  if (!values.fixture) {
    const runDir = values.run ?? (await findLatestRunDir(resolveRunsRoot()));
    if (runDir !== undefined) {
      const precedents =
        values.precedents === undefined ? [] : await loadPrecedents(values.precedents);
      // A mock run keeps its cases apart from real ones, and its report is sample data.
      const mockStore = mockRunStore(basename(runDir), process.env);
      const storeRoot = values.store ?? mockStore;
      const inputs = await loadRunInputs({ runDir, storeRoot, precedents });
      return { inputs, sample: mockStore !== undefined };
    }
    if (!values['fallback-fixture']) throw new Error('no run found under runs/; try --fixture');
  }
  return { inputs: await loadFixtureInputs(), sample: true };
}

export interface ReportCliDeps {
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
}

/** `npm run report`: writes the docket site and report.json. Returns the process exit code. */
export async function reportMain(
  args: readonly string[],
  deps: ReportCliDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text));
  const err = deps.err ?? ((text: string) => console.error(text));
  let values: Values;
  try {
    values = parse(args);
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n\n${REPORT_USAGE}`);
    return 2;
  }
  if (values.help) {
    out(REPORT_USAGE);
    return 0;
  }
  try {
    const { inputs, sample } = await inputsFor(values);
    const siteDir = resolve(values.out);
    const target = join(siteDir, reportDate(inputs.events));
    const report = await generateReport(inputs, target, { links: linkOptions(values), sample });
    await writeSiteIndex(siteDir);
    out(`Report for ${report.runId} written to ${target}`);
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await reportMain(process.argv.slice(2));
}
