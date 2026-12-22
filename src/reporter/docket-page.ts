import type { Precedent } from '../contracts/index.js';
import { html, type Child } from './html.js';
import { duration, link, page, percent } from './layout.js';
import { docketUrl, prUrl, sonarPrUrl, type LinkConfig } from './links.js';
import type { CaseView, Outcome, RunView } from './model.js';
import { withOutcome } from './report.js';
import { oneLine } from './sanitize.js';
import type { Report } from './schema.js';

export const OUTCOME_LABELS: Readonly<Record<Outcome, string>> = {
  fixed: 'Fixed',
  safe: 'Ruled safe',
  hung: 'Hung jury',
  needs_human: 'Needs you',
};

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function stat(value: string | number, label: string, note?: string): Child {
  return html`<div class="stat">
    <dt>${label}</dt>
    <dd>${value}</dd>
    ${note !== undefined && html`<dd class="note">${note}</dd>`}
  </div>`;
}

function costStat(report: Report): Child {
  const { costUsd, inputTokens, outputTokens } = report.headline;
  const tokens = `${(inputTokens + outputTokens).toLocaleString('en-US')} tokens`;
  return costUsd === null
    ? stat(tokens.replace(' tokens', ''), 'Model tokens', 'dollar cost not reported')
    : stat(`$${costUsd.toFixed(2)}`, 'Cost', tokens);
}

function statGrid(report: Report): Child {
  const h = report.headline;
  const onDocket = h.casesOnDocket === null ? undefined : `of ${h.casesOnDocket} on the docket`;
  return html`<dl class="stats">
    ${stat(h.casesHeard, 'Cases heard', onDocket)} ${stat(duration(h.durationSeconds), 'Duration')}
    ${stat(h.fixesMerged, 'Fixes merged', 'all passed SonarQube')}
    ${stat(h.hungJuries, 'Hung juries')} ${costStat(report)}
    ${stat(h.restarts, 'Restarts', h.restarts > 0 ? 'resumed from checkpoint' : undefined)}
  </dl>`;
}

/** The one sentence a reader needs if they read nothing else. */
function verdictLine(report: Report): string {
  const h = report.headline;
  const waiting = h.ruledSafe + h.hungJuries + h.needsHuman;
  const fixed = `${plural(h.fixesMerged, 'fix', 'fixes')} merged`;
  if (waiting === 0) return `${fixed}. Nothing is waiting for you.`;
  return `${fixed}, ${plural(waiting, 'case')} waiting for you.`;
}

function meta(c: CaseView): Child {
  const where = c.file === null ? null : `${c.file}${c.line === null ? '' : `:${c.line}`}`;
  return html`<p class="meta">
    <code>${c.rule}</code>
    ${c.severity !== null && html`<span>${c.severity}</span>`}
    ${where !== null && html`<code>${where}</code>`}
  </p>`;
}

function proof(c: CaseView, links: LinkConfig): Child {
  if (c.mergedPr === null) return null;
  return html`<p class="links">
    ${link(prUrl(links, c.mergedPr), `PR #${c.mergedPr}`)}
    ${link(sonarPrUrl(links, c.mergedPr), 'SonarQube result')}
  </p>`;
}

function confidence(c: CaseView): Child {
  if (c.outcome !== 'safe') return null;
  const value = c.confidence === null ? 'not recorded' : percent(c.confidence);
  const cites = c.citedPrecedents.length === 0 ? 'none' : c.citedPrecedents.join(', ');
  return html`<p class="confidence">
    Confidence <strong>${value}</strong> · Precedent <strong>${cites}</strong>
  </p>`;
}

function card(c: CaseView, links: LinkConfig): Child {
  return html`<li class="card ${c.outcome}">
    <p class="tag">${OUTCOME_LABELS[c.outcome]}</p>
    <h3><a href="${c.page}">${c.title}</a></h3>
    ${meta(c)}
    <p>${oneLine(c.reasoning, 220)}</p>
    ${confidence(c)} ${proof(c, links)}
  </li>`;
}

interface Section {
  id: string;
  title: string;
  intro: string;
  cases: CaseView[];
  empty: string;
}

function section(s: Section, links: LinkConfig): Child {
  const list =
    s.cases.length === 0
      ? html`<p class="empty">${s.empty}</p>`
      : html`<ul class="cards">
          ${s.cases.map((c) => card(c, links))}
        </ul>`;
  return html`<section id="${s.id}" aria-labelledby="${s.id}-title">
    <h2 id="${s.id}-title">${s.title} <span class="count">${s.cases.length}</span></h2>
    <p class="intro">${s.intro}</p>
    ${list}
  </section>`;
}

function sections(view: RunView): Section[] {
  return [
    {
      id: 'fixed',
      title: 'Fixed',
      intro: 'Merged only after SonarQube passed the pull request.',
      cases: withOutcome(view, 'fixed'),
      empty: 'No fix was merged tonight.',
    },
    {
      id: 'needs-you',
      title: 'Needs you',
      intro: 'The court could not settle these.',
      cases: [...withOutcome(view, 'hung'), ...withOutcome(view, 'needs_human')],
      empty: 'No open questions.',
    },
    {
      id: 'ruled-safe',
      title: 'Ruled safe',
      intro: 'A recommendation only. Each stays open in SonarQube until a human accepts it.',
      cases: withOutcome(view, 'safe'),
      empty: 'No case was ruled safe.',
    },
  ];
}

function precedentTeaser(precedents: readonly Precedent[]): Child {
  const items = precedents.map(
    (p) =>
      html`<li>
        <strong>${p.id}</strong> <span class="pill">${p.status}</span> ${oneLine(p.summary, 160)}
      </li>`,
  );
  const list =
    items.length === 0
      ? html`<p class="empty">No precedents yet.</p>`
      : html`<ul class="plain">
          ${items}
        </ul>`;
  return html`<section id="precedents" aria-labelledby="precedents-title">
    <h2 id="precedents-title">Precedents <span class="count">${precedents.length}</span></h2>
    ${list}
    <p><a href="precedents.html">All precedents</a></p>
  </section>`;
}

export function docketPage(view: RunView, report: Report, links: LinkConfig): string {
  const body = html`<header class="hero">
      <p class="kicker">Morning docket · ${view.date}</p>
      <h1>${verdictLine(report)}</h1>
      <p class="pledge">Agents marked nothing safe on their own.</p>
      <p><a class="cta" href="${docketUrl(links)}">Decide on the GitHub docket issue</a></p>
    </header>
    ${statGrid(report)} ${sections(view).map((s) => section(s, links))}
    ${precedentTeaser(view.precedents)}`;
  return page({ title: `Night Court docket ${view.date}`, root: '', sample: report.sample }, body);
}
