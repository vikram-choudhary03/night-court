import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { casePage } from './case-page.js';
import { docketPage } from './docket-page.js';
import { html } from './html.js';
import { page } from './layout.js';
import { LinkConfigSchema, type LinkConfig, type LinkOptions } from './links.js';
import { buildRunView, type ReportInputs, type RunView } from './model.js';
import { precedentsPage } from './precedents-page.js';
import { buildReport } from './report.js';
import type { Report } from './schema.js';
import { STYLE } from './style.js';

export interface GenerateOptions {
  links?: LinkOptions;
  /** Marks every page and report.json as sample data. */
  sample?: boolean;
}

/** File name (relative to the report directory) to content. */
export function renderSite(
  view: RunView,
  links: LinkConfig,
  sample: boolean,
): { report: Report; files: Map<string, string> } {
  const report = buildReport(view, links, sample);
  const files = new Map<string, string>([
    ['index.html', docketPage(view, report, links)],
    ['precedents.html', precedentsPage(view, sample)],
    ['style.css', STYLE],
    ['report.json', `${JSON.stringify(report, null, 2)}\n`],
  ]);
  for (const c of view.cases) files.set(c.page, casePage(view, c, links, sample));
  return { report, files };
}

/**
 * Writes the static site and report.json for one finished run into `outDir` (normally
 * site/<date>/). Re-running replaces the previous output, so it is safe after a crash.
 */
export async function generateReport(
  inputs: ReportInputs,
  outDir: string,
  options: GenerateOptions = {},
): Promise<Report> {
  const links = LinkConfigSchema.parse(options.links ?? {});
  const { report, files } = renderSite(buildRunView(inputs), links, options.sample ?? false);
  // Case pages of an earlier render must not survive a re-run.
  await rm(join(outDir, 'case'), { recursive: true, force: true });
  for (const [name, content] of files) {
    const path = join(outDir, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
  }
  return report;
}

/** Writes site/index.html: the list of every dated docket, newest first. */
export async function writeSiteIndex(siteDir: string): Promise<void> {
  const entries = await readdir(siteDir, { withFileTypes: true });
  const dates = entries
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
  const body = html`<header class="hero"><h1>Morning dockets</h1></header>
    <ul>
      ${dates.map((date) => html`<li><a href="${date}/index.html">${date}</a></li>`)}
    </ul>`;
  const latest = dates[0] === undefined ? '' : `${dates[0]}/`;
  await writeFile(join(siteDir, 'style.css'), STYLE, 'utf8');
  const index = page({ title: 'Night Court dockets', root: '', sample: false }, body);
  // The root page has no precedents of its own: point at the latest docket's.
  await writeFile(
    join(siteDir, 'index.html'),
    index.replace('href="precedents.html"', `href="${latest}precedents.html"`),
    'utf8',
  );
}
