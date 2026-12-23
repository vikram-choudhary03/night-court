import { scalesMark } from './charts.js';
import { html, type Child, type Html } from './html.js';

export interface PageOptions {
  title: string;
  /** Relative path back to the report directory: '' or '../'. */
  root: string;
  sample: boolean;
  /** Run date (YYYY-MM-DD), shown on the right of the top bar. */
  date?: string;
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** `Wed 23 Dec 2026` for `2026-12-23`; anything unparsable is shown as given. */
export function longDate(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(ms) ? date : DAY.format(ms).replace(',', '');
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
        <meta name="color-scheme" content="light" />
        <title>${options.title}</title>
        <link rel="stylesheet" href="${options.root}style.css" />
      </head>
      <body>
        ${banner}
        <nav aria-label="Report">
          <a class="brand" href="${options.root}index.html"
            >${scalesMark()}<span>Night Court</span></a
          >
          ${
            options.date !== undefined &&
            html`<time class="nav-date" datetime="${options.date}">${longDate(options.date)}</time>`
          }
        </nav>
        <main>${body}</main>
        <footer>
          <p>
            Filed by Agent Reporter · Built with Tirion · Running on Omega · Gated by SonarQube ·
            <a href="${options.root}precedents.html">Precedents</a>
          </p>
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
  if (hours === 0) return `${minutes}m`;
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}
