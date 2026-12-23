/**
 * The one place the site reads a run. It reuses the reporter's tested code from ../src (loading,
 * the run view, report.json and links), so the site and the GitHub issue tell the same numbers.
 *
 * Environment (all optional):
 *   NC_RUN_DIR        runs/<date>/<runId>/ holding events.jsonl
 *   NC_STORE          case store root (default .omega/runs of the current directory)
 *   NC_REPO           owner/repo the court worked on
 *   NC_SONAR_PROJECT  SonarQube Cloud project key
 *   NC_DOCKET_URL     the docket issue on GitHub
 * Without NC_RUN_DIR the committed sample run is shown, marked as sample data.
 */
import { loadFixtureInputs, loadRunInputs } from '../../../src/reporter/index.js';
import { LinkConfigSchema, docketUrl, type LinkConfig } from '../../../src/reporter/links.js';
import { buildRunView, type RunView } from '../../../src/reporter/model.js';
import { buildReport } from '../../../src/reporter/report.js';
import type { Report } from '../../../src/reporter/schema.js';

export interface SiteRun {
  view: RunView;
  report: Report;
  links: LinkConfig;
  /** Where "Review on GitHub" goes. */
  docketHref: string;
  sample: boolean;
}

const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
};

/** Only an https GitHub URL may become the primary button. */
export function safeDocketUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'github.com' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Reads the run named by the environment, uncached. Pages use getRun(). */
export async function loadRun(): Promise<SiteRun> {
  const runDir = env('NC_RUN_DIR');
  const sample = runDir === undefined;
  const inputs = sample
    ? await loadFixtureInputs()
    : await loadRunInputs({ runDir, storeRoot: env('NC_STORE') });
  const docketRaw = env('NC_DOCKET_URL');
  const issue = docketRaw === undefined ? undefined : /\/issues\/(\d+)/.exec(docketRaw)?.[1];
  const links = LinkConfigSchema.parse({
    ...(env('NC_REPO') === undefined ? {} : { repo: env('NC_REPO') }),
    ...(env('NC_SONAR_PROJECT') === undefined ? {} : { sonarProject: env('NC_SONAR_PROJECT') }),
    ...(issue === undefined ? {} : { docketIssue: Number(issue) }),
  });
  const view = buildRunView(inputs);
  const report = buildReport(view, links, sample);
  return { view, report, links, docketHref: safeDocketUrl(docketRaw) ?? docketUrl(links), sample };
}

let cached: Promise<SiteRun> | undefined;

/** The run, loaded once per build and shared by every page. */
export function getRun(): Promise<SiteRun> {
  cached ??= loadRun();
  return cached;
}
