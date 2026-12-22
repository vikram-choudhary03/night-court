import { html, type Child, type Html } from './html.js';

export interface PageOptions {
  title: string;
  /** Relative path back to the report directory: '' or '../'. */
  root: string;
  sample: boolean;
}

export function page(options: PageOptions, body: Child): string {
  const banner: Html | false =
    options.sample &&
    html`<p class="sample" role="note">
      <strong>Sample data.</strong> This is the committed fixture run, not a real night.
    </p>`;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <!-- No scripts, no inline styles, no third parties. -->
        <meta
          http-equiv="Content-Security-Policy"
          content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'"
        />
        <meta name="referrer" content="no-referrer" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${options.title}</title>
        <link rel="stylesheet" href="${options.root}style.css" />
      </head>
      <body>
        ${banner}
        <nav aria-label="Report">
          <a class="brand" href="${options.root}index.html">⚖️ Night Court</a>
          <a href="${options.root}precedents.html">Precedents</a>
        </nav>
        <main>${body}</main>
        <footer>
          Read-only report. Nothing here can change code or SonarQube: decisions are made on the
          GitHub docket issue.
        </footer>
      </body>
    </html> `.value;
}

export function link(href: string | null, label: string): Child {
  return href === null ? label : html`<a href="${href}" rel="noopener noreferrer">${label}</a>`;
}

export const percent = (confidence: number): string => `${Math.round(confidence * 100)}%`;

export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes}m` : `${hours}h ${minutes % 60}m`;
}
