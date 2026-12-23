/** The whole stylesheet: system fonts only, light and dark, readable from 320px up. */
export const STYLE = `:root {
  color-scheme: light dark;
  --bg: #f7f5f0;
  --card: #ffffff;
  --ink: #17191f;
  --soft: #4a4f5c;
  --line: #dcd7cb;
  --link: #1d4ed8;
  --fixed: #146c43;
  --needs: #a3360a;
  --safe: #1f5a99;
  --banner: #fff1c2;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101218;
    --card: #191c25;
    --ink: #eceae4;
    --soft: #b9bdc9;
    --line: #323745;
    --link: #93b4ff;
    --fixed: #6fd3a2;
    --needs: #ffa476;
    --safe: #8cc2f5;
    --banner: #453a0c;
  }
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 1rem/1.55 system-ui, sans-serif;
  overflow-wrap: anywhere;
}
a {
  color: var(--link);
}
nav,
main,
footer {
  max-width: 68rem;
  margin: 0 auto;
  padding: 0 1.25rem;
}
nav {
  display: flex;
  justify-content: space-between;
  padding-top: 1rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid var(--line);
}
.brand {
  font-weight: 700;
  color: var(--ink);
  text-decoration: none;
}
footer {
  margin-top: 3rem;
  padding-bottom: 2rem;
  color: var(--soft);
  font-size: 0.875rem;
}
.sample {
  margin: 0;
  padding: 0.5rem 1.25rem;
  background: var(--banner);
  text-align: center;
}
h1,
h2,
h3 {
  font-family: Georgia, 'Times New Roman', serif;
  line-height: 1.2;
}
h1 {
  font-size: clamp(1.8rem, 5vw, 3rem);
  margin: 0.25rem 0 0.75rem;
}
h2 {
  margin: 2.5rem 0 0.25rem;
}
h3 {
  margin: 0.25rem 0;
  font-size: 1.2rem;
}
.hero {
  padding-top: 2rem;
}
.kicker,
.intro,
.meta,
.empty,
figcaption,
caption {
  color: var(--soft);
  font-size: 0.9rem;
}
.kicker {
  margin: 0;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.pledge {
  font-weight: 600;
}
.night {
  max-width: 46rem;
  font-size: 1.05rem;
  line-height: 1.6;
  color: var(--soft);
}
.night strong {
  color: var(--ink);
}
.sonar-says {
  margin: 0.25rem 0 0.5rem;
  color: var(--soft);
  font-size: 0.9rem;
  font-style: italic;
}
.cta {
  display: inline-block;
  padding: 0.7rem 1.2rem;
  border: 2px solid var(--link);
  border-radius: 0.5rem;
  background: var(--link);
  color: var(--bg);
  font-weight: 700;
  text-decoration: none;
}
.roster th[scope='row'] {
  white-space: nowrap;
}
.roster td:last-child {
  min-width: 12rem;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
  gap: 0.75rem;
  margin: 1.5rem 0 0;
}
.stat {
  padding: 0.9rem 1rem;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 0.75rem;
}
.stat dt {
  color: var(--soft);
  font-size: 0.85rem;
}
.stat dd {
  margin: 0;
  font: 700 2rem/1.2 Georgia, serif;
}
.stat dd.note {
  color: var(--soft);
  font: 0.8rem/1.4 system-ui, sans-serif;
}
.count,
.pill {
  display: inline-block;
  padding: 0 0.55rem;
  border: 1px solid var(--line);
  border-radius: 1rem;
  font: 0.8rem/1.6 system-ui, sans-serif;
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 1rem;
  padding: 0;
  list-style: none;
}
.card {
  --accent: var(--needs);
  padding: 1rem 1.1rem;
  background: var(--card);
  border: 1px solid var(--line);
  border-top: 4px solid var(--accent);
  border-radius: 0.75rem;
}
section.card {
  margin-top: 1.5rem;
}
section.card h2 {
  margin-top: 0;
}
.fixed {
  --accent: var(--fixed);
}
.safe {
  --accent: var(--safe);
}
.hung,
.needs_human {
  --accent: var(--needs);
}
.tag {
  margin: 0;
  color: var(--accent);
  font-size: 0.8rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.75rem;
  margin: 0.25rem 0;
}
.links {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 2rem;
}
.facts dt {
  color: var(--soft);
  font-size: 0.8rem;
}
.facts dd {
  margin: 0;
  font-weight: 600;
}
.sides {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
  gap: 1rem;
}
.side {
  padding: 0 1.1rem;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 0.75rem;
}
.side h3 {
  margin-top: 1rem;
}
figure {
  margin: 0.75rem 0;
}
pre,
.scroll {
  overflow-x: auto;
}
pre {
  padding: 0.75rem 1rem;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 0.5rem;
  overflow-wrap: normal;
}
.plain {
  padding: 0;
  list-style: none;
}
.plain li {
  margin-bottom: 0.75rem;
}
table {
  width: 100%;
  border-collapse: collapse;
  overflow-wrap: normal;
}
th,
td {
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
td:last-child {
  min-width: 16rem;
}
time {
  color: var(--soft);
  font-variant-numeric: tabular-nums;
  margin-right: 0.5rem;
}
`;
