/**
 * The whole stylesheet: "the overnight forecast". A light morning page, one system sans family with
 * tabular figures, verdicts as weather states (each paired with a shape or a word, never colour
 * alone). No web fonts, no images, no scripts; readable from 320px up and on paper.
 */
export const STYLE = `:root {
  color-scheme: light;
  --paper: #fbfcfd;
  --sky: #eaf1f8;
  --ink: #15181d;
  --soft: #474f5b;
  --faint: #5f6773;
  --line: #e2e6eb;
  --line-strong: #c9d0d8;
  --wash: #f2f4f7;
  --clear: #187a43;
  --clear-wash: #e5f3ea;
  --showers: #1d5fc0;
  --showers-wash: #e7effb;
  --watch: #8f5300;
  --watch-fill: #e39a1c;
  --watch-wash: #fcf1dc;
  --storm: #bf2b2b;
  --storm-wash: #fbe9e7;
  --yellow: #f3d34a;
  --amber: #f0a43a;
  --sans: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, 'Helvetica Neue',
    sans-serif;
  --display: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Roboto,
    'Helvetica Neue', sans-serif;
  --mono: ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace;
  --page: 65rem;
  --measure: 68ch;
}
*,
*::before,
*::after {
  box-sizing: border-box;
}
html {
  background: var(--paper);
  -webkit-text-size-adjust: 100%;
}
body {
  margin: 0;
  min-height: 100vh;
  color: var(--ink);
  font: 1rem/1.55 var(--sans);
  font-feature-settings: 'kern';
  overflow-wrap: break-word;
  -webkit-font-smoothing: antialiased;
  background: linear-gradient(180deg, var(--sky) 0, var(--paper) 34rem) no-repeat, var(--paper);
}
::selection {
  background: #cfe0f7;
  color: var(--ink);
}
a {
  color: var(--showers);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.2em;
}
a:hover {
  color: #144a99;
  text-decoration-thickness: 2px;
}
:focus-visible {
  outline: 2px solid var(--showers);
  outline-offset: 3px;
  border-radius: 4px;
}
code,
pre,
time {
  font-family: var(--mono);
}
nav,
main,
footer {
  max-width: var(--page);
  margin: 0 auto;
  padding: 0 1.5rem;
}

/* Top bar */
nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding-top: 1rem;
  padding-bottom: 1rem;
  font-size: 0.9375rem;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--ink);
  font-weight: 600;
  letter-spacing: -0.01em;
  text-decoration: none;
}
.brand:hover {
  color: var(--ink);
}
.mark-scales {
  width: 1.4rem;
  height: 1.4rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.nav-date {
  color: var(--faint);
  font-family: var(--sans);
  font-variant-numeric: tabular-nums;
}
.sample {
  margin: 0;
  padding: 0.55rem 1.5rem;
  background: var(--watch-wash);
  color: var(--watch);
  font-size: 0.9rem;
  text-align: center;
}

/* Sections */
main {
  padding-bottom: 3rem;
}
section {
  margin-top: 4.5rem;
}
h1,
h2,
h3 {
  font-family: var(--display);
  text-wrap: balance;
}
h2 {
  margin: 0 0 0.35rem;
  font-size: 1.5rem;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
h3 {
  margin: 0 0 0.5rem;
  font-size: 1.0625rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.count {
  margin-left: 0.25rem;
  color: var(--faint);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.lede,
.empty {
  max-width: var(--measure);
  margin: 0 0 1.25rem;
  color: var(--soft);
}
.empty {
  color: var(--faint);
}

/* First viewport */
.hero {
  padding: clamp(2.5rem, 7vh, 4.5rem) 0 0;
}
.where {
  margin: 0 0 1rem;
  color: var(--soft);
  font-size: 1rem;
  font-variant-numeric: tabular-nums;
}
.where strong {
  color: var(--ink);
  font-weight: 600;
}
.hero h1 {
  max-width: 22ch;
  margin: 0;
  font-size: clamp(2.3rem, 5.6vw, 4.25rem);
  font-weight: 700;
  letter-spacing: -0.035em;
  line-height: 1.04;
}
.sky {
  display: block;
}
.sky-rest {
  color: var(--soft);
  font-weight: 600;
}
.outcome {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.9rem;
  margin: 1.75rem 0 0;
  font-variant-numeric: tabular-nums;
}
.fig {
  display: inline-flex;
  align-items: baseline;
  gap: 0.4rem;
  white-space: nowrap;
}
.fig-n {
  font-family: var(--display);
  font-size: clamp(2rem, 4.4vw, 3.1rem);
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
}
.fig-l {
  color: var(--soft);
  font-size: 1.0625rem;
}
.fig.fixed .fig-n {
  color: var(--clear);
}
.fig.safe .fig-n {
  color: var(--showers);
}
.fig.needs .fig-n {
  color: var(--watch);
}
.fig.zero .fig-n {
  color: var(--faint);
}
.sep {
  color: var(--faint);
  font-size: 1.25rem;
  line-height: 1;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.5rem;
  margin: 2rem 0 0;
}
.button {
  display: inline-flex;
  align-items: center;
  min-height: 2.875rem;
  padding: 0 1.4rem;
  border-radius: 999px;
  background: var(--ink);
  color: #fff;
  font-weight: 600;
  text-decoration: none;
  transition:
    background-color 160ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}
.button:hover {
  background: #2b3038;
  color: #fff;
}
.button:active {
  transform: scale(0.98);
}
.button:focus-visible {
  border-radius: 999px;
}
.quiet {
  color: var(--ink);
  font-weight: 500;
}
.quiet:hover {
  color: var(--storm);
}
.promise {
  margin: 0.9rem 0 0;
  color: var(--faint);
  font-size: 0.9375rem;
}

/* The night */
#night {
  margin-top: 3rem;
}
.chart {
  margin: 1rem 0 0;
  overflow-x: auto;
}
.chart svg {
  display: block;
  width: 100%;
  height: auto;
  min-width: 46rem;
  font-family: var(--sans);
  font-variant-numeric: tabular-nums;
}
.facts-line {
  max-width: none;
  margin: 1rem 0 0;
  color: var(--faint);
  font-size: 0.9375rem;
  font-variant-numeric: tabular-nums;
}
/* nightStrip (fallback chart) */
.tick line {
  stroke: var(--line);
}
.tick text,
.lane-label {
  fill: var(--faint);
  font-size: 12px;
}
.lane-line {
  stroke: var(--line-strong);
}
.mark {
  stroke: var(--paper);
  stroke-width: 1.5;
}
.mark.safe {
  fill: var(--showers);
}
.mark.unsure {
  fill: var(--watch-fill);
}
.mark.exploitable {
  fill: var(--storm);
}
.mark.fixed {
  fill: var(--clear);
}
.mark.outage {
  fill: var(--faint);
}
.mark.watch {
  fill: var(--line-strong);
}
.restart line {
  stroke: var(--storm);
  stroke-dasharray: 3 3;
}
.restart text {
  fill: var(--storm);
  font-size: 11px;
}

/* Warnings */
.warnings {
  max-width: 52rem;
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}
.warning {
  display: grid;
  grid-template-columns: 4.25rem 2.75rem minmax(0, 1fr);
  align-items: start;
  gap: 0.25rem 1rem;
  padding: 1.1rem 0;
  border-bottom: 1px solid var(--line);
}
.level {
  justify-self: start;
  margin-top: 0.3rem;
  padding: 0.15rem 0.55rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.warning.red .level {
  background: var(--storm);
  color: #fff;
}
.warning.amber .level {
  background: var(--amber);
  color: var(--ink);
}
.warning.yellow .level {
  background: var(--yellow);
  color: var(--ink);
}
.warning-count {
  font-family: var(--display);
  font-size: 1.75rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.warning-text p {
  margin: 0;
}
.warning-title {
  font-weight: 500;
}
.warning-text .warning-did {
  margin-top: 0.2rem;
  color: var(--soft);
  font-size: 0.9375rem;
}

/* Today's outlook */
.group {
  margin-top: 2.25rem;
}
.group h3 {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.group h3::before {
  content: '';
  width: 0.7rem;
  height: 0.7rem;
  flex: none;
}
.group.needs-you h3::before {
  background: var(--watch-fill);
  transform: rotate(45deg) scale(0.85);
}
.group.ruled-safe h3::before {
  background: var(--showers);
  border-radius: 50%;
}
.group.fixed h3::before {
  border: 2.5px solid var(--clear);
  border-radius: 50%;
}
.cases {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}
.case {
  display: grid;
  grid-template-columns: 1rem minmax(0, 1fr) auto;
  align-items: start;
  gap: 0 0.9rem;
  padding: 0.85rem 0;
  border-bottom: 1px solid var(--line);
}
.dot {
  justify-self: center;
  width: 0.5rem;
  height: 0.5rem;
  margin-top: 0.5rem;
  border-radius: 50%;
  background: var(--faint);
}
.needs_human .dot,
.hung .dot {
  border-radius: 1.5px;
  background: var(--watch-fill);
  transform: rotate(45deg) scale(0.85);
}
.safe .dot {
  background: var(--showers);
}
.fixed .dot {
  border: 2px solid var(--clear);
  background: transparent;
}
.dot.sev-blocker {
  width: 0.95rem;
  height: 0.95rem;
  margin-top: 0.3rem;
}
.dot.sev-high,
.dot.sev-critical {
  width: 0.78rem;
  height: 0.78rem;
  margin-top: 0.38rem;
}
.dot.sev-medium,
.dot.sev-major {
  width: 0.6rem;
  height: 0.6rem;
  margin-top: 0.47rem;
}
.dot.sev-low,
.dot.sev-minor,
.dot.sev-info {
  width: 0.4rem;
  height: 0.4rem;
  margin-top: 0.57rem;
}
.case-title {
  color: var(--ink);
  font-weight: 550;
  text-decoration: none;
}
.case-title:hover {
  color: var(--showers);
  text-decoration: underline;
}
.case-meta {
  margin: 0.1rem 0 0;
  color: var(--faint);
  font-size: 0.8125rem;
}
.case-meta code {
  margin-left: 0.35rem;
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}
.case-proof {
  margin: 0.35rem 0 0;
  font-size: 0.875rem;
}
.why {
  margin-top: 0.2rem;
  font-size: 0.875rem;
}
.why summary {
  display: inline-block;
  color: var(--faint);
  cursor: pointer;
  list-style: none;
}
.why summary::-webkit-details-marker {
  display: none;
}
.why summary::after {
  content: ' +';
}
.why[open] summary::after {
  content: ' −';
}
.why summary:hover {
  color: var(--ink);
}
.why p {
  max-width: var(--measure);
  margin: 0.3rem 0 0.2rem;
  color: var(--soft);
}
.chip {
  margin-top: 0.1rem;
  padding: 0.15rem 0.6rem;
  border-radius: 999px;
  background: var(--wash);
  color: var(--soft);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.chip.unreadable,
.chip.one_sided,
.chip.not_reached,
.chip.low_confidence,
.chip.court_unsure,
.chip.conceded,
.chip.no_attack_path {
  background: var(--watch-wash);
  color: var(--watch);
}
.chip.hung,
.chip.fix_failed {
  background: var(--storm-wash);
  color: var(--storm);
}
.chip.sure {
  background: var(--showers-wash);
  color: var(--showers);
}
.chip.fixed {
  background: var(--clear-wash);
  color: var(--clear);
}
.more {
  margin-top: 0;
}
.more > summary {
  display: inline-block;
  margin-top: 0.75rem;
  padding: 0.4rem 0;
  color: var(--showers);
  font-weight: 500;
  cursor: pointer;
  list-style: none;
}
.more > summary::-webkit-details-marker {
  display: none;
}
.more > summary::after {
  content: ' ↓';
}
.more[open] > summary::after {
  content: ' ↑';
}
.more > summary:hover {
  text-decoration: underline;
  text-underline-offset: 0.2em;
}
.no-fix {
  margin-top: 2.25rem;
}

/* How the court works */
.route-wrap {
  margin: 1rem 0 0;
  overflow-x: auto;
}
.route {
  display: block;
  width: 100%;
  min-width: 44rem;
  height: auto;
  font-family: var(--sans);
}
.route .line {
  fill: none;
  stroke-width: 5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.route .main {
  stroke: var(--ink);
}
.route .up {
  stroke: var(--storm);
}
.route .down {
  stroke: var(--watch-fill);
}
.route .station circle,
.route .station rect {
  fill: #fff;
  stroke: var(--ink);
  stroke-width: 3;
}
.route .terminal circle {
  fill: var(--ink);
}
.route text {
  fill: var(--ink);
  font-size: 14px;
  font-weight: 500;
}
.route .branch {
  fill: var(--faint);
  font-size: 13px;
  font-style: italic;
  font-weight: 400;
}
.crew dl {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
  gap: 0.5rem 2rem;
  max-width: 52rem;
  margin: 0.75rem 0 0;
}
.crew dt {
  font-weight: 550;
}
.crew dd {
  margin: 0;
  color: var(--faint);
  font-family: var(--mono);
  font-size: 0.8125rem;
}

/* Footer */
footer {
  padding-top: 1.5rem;
  padding-bottom: 2.5rem;
  border-top: 1px solid var(--line);
  color: var(--faint);
  font-size: 0.875rem;
}
footer p {
  margin: 0;
}
footer a {
  color: var(--soft);
}

/* Case and precedents pages */
.sonar-says {
  max-width: var(--measure);
  margin: 0.75rem 0 0;
  color: var(--soft);
}
.case-hero h1 {
  max-width: 24ch;
  font-size: clamp(2rem, 4.2vw, 3.1rem);
}
.table-section {
  margin-top: 2rem;
}
.case-where {
  margin: 0.75rem 0 0;
  color: var(--faint);
  font-size: 0.9375rem;
}
.case-where code {
  font-size: 0.875rem;
  overflow-wrap: anywhere;
}
.tag {
  display: inline-block;
  margin: 1.25rem 0 0;
  padding: 0.2rem 0.75rem;
  border-radius: 999px;
  background: var(--wash);
  color: var(--soft);
  font-size: 0.875rem;
  font-weight: 600;
}
.tag.safe {
  background: var(--showers-wash);
  color: var(--showers);
}
.tag.fixed {
  background: var(--clear-wash);
  color: var(--clear);
}
.tag.needs_human {
  background: var(--watch-wash);
  color: var(--watch);
}
.tag.hung {
  background: var(--storm-wash);
  color: var(--storm);
}
.hero .tag + .sonar-says {
  margin-top: 0.75rem;
}
.ruling p {
  max-width: var(--measure);
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem 2.5rem;
  margin: 1rem 0 1.25rem;
  padding: 1rem 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}
.facts dt {
  color: var(--faint);
  font-size: 0.8125rem;
}
.facts dd {
  margin: 0.1rem 0 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.sides {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
  gap: 1.5rem 2.5rem;
}
.side h3 {
  padding-bottom: 0.5rem;
  border-bottom: 2px solid var(--line-strong);
}
.side.prosecution h3 {
  border-bottom-color: var(--storm);
}
.side.defense h3 {
  border-bottom-color: var(--showers);
}
.side ul {
  padding-left: 1.1rem;
}
.side li {
  margin-bottom: 0.45rem;
  color: var(--soft);
}
.meta {
  color: var(--faint);
  font-size: 0.875rem;
}
.pill {
  display: inline-block;
  padding: 0.05rem 0.5rem;
  border-radius: 999px;
  background: var(--wash);
  color: var(--soft);
  font-size: 0.75rem;
  font-weight: 600;
}
figure {
  margin: 0.75rem 0;
}
figcaption {
  margin-bottom: 0.35rem;
  color: var(--faint);
  font-size: 0.8125rem;
}
pre,
.scroll {
  overflow-x: auto;
}
pre {
  margin: 0;
  padding: 0.9rem 1.1rem;
  border-radius: 10px;
  background: var(--wash);
  color: var(--ink);
  font-size: 0.85rem;
  line-height: 1.5;
  overflow-wrap: normal;
}
.plain {
  max-width: 52rem;
  padding: 0;
  list-style: none;
}
.plain li {
  margin-bottom: 1rem;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9375rem;
  overflow-wrap: normal;
}
caption {
  padding-bottom: 0.75rem;
  color: var(--soft);
  text-align: left;
}
th,
td {
  padding: 0.6rem 0.75rem 0.6rem 0;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
thead th {
  color: var(--faint);
  font-size: 0.8125rem;
  font-weight: 500;
}
td:last-child {
  min-width: 16rem;
}
.timeline {
  max-width: 52rem;
  margin: 1rem 0 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--line);
}
.timeline li {
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--line);
  color: var(--soft);
}
.timeline strong {
  color: var(--ink);
  font-weight: 600;
}
time {
  margin-right: 0.5rem;
  color: var(--faint);
  font-size: 0.85em;
  font-variant-numeric: tabular-nums;
}
main > ul {
  padding-left: 1.1rem;
}

@media (max-width: 640px) {
  nav,
  main,
  footer {
    padding-left: 1.1rem;
    padding-right: 1.1rem;
  }
  section {
    margin-top: 3.5rem;
  }
  .outcome {
    gap: 0.25rem 0.7rem;
  }
  .warning {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0.4rem 0.75rem;
  }
  .warning-count {
    text-align: left;
  }
  .warning-text {
    grid-column: 1 / -1;
  }
  .case {
    grid-template-columns: 1rem minmax(0, 1fr);
  }
  .case > .chip {
    grid-column: 2;
    justify-self: start;
    margin-top: 0.4rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  * {
    transition: none !important;
  }
}
@media print {
  body {
    background: #fff;
  }
  .button {
    border: 1px solid var(--ink);
    background: #fff;
    color: var(--ink);
  }
  .more > summary,
  .why summary {
    display: none;
  }
}
`;
