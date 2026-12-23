import type { Precedent } from '../contracts/index.js';
import { hasRuleTitle, ruleTitle } from '../sonar/ruleTitles.js';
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
    ? stat(tokens.replace(' tokens', ''), 'AI tokens', 'no paid usage reported')
    : stat(`$${costUsd.toFixed(2)}`, 'Cost', tokens);
}

/** Minutes a person would spend triaging one security issue by hand: read, trace, decide. */
export const MINUTES_PER_TRIAGE = 15;

const IST_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `14:05 IST` for an ISO timestamp. */
export function istTime(iso: string): string {
  return `${IST_TIME.format(new Date(iso))} IST`;
}

/** The night in one line: when it ran, for how long, and what it did after the docket. */
function nightStrip(view: RunView, report: Report, links: LinkConfig): Child {
  const s = view.stats;
  const saved = report.headline.casesHeard * MINUTES_PER_TRIAGE;
  const savedText = saved >= 60 ? duration(saved * 60) : `${saved} min`;
  return html`<p class="night">
    The court sat from <strong>${istTime(s.startedAt)}</strong> to
    <strong>${istTime(s.endedAt)}</strong> (${duration(s.durationSeconds)}, nobody touching it) on
    SonarQube security issues in <code>${links.repo}</code>.
    ${
      s.watchChecks > 0 &&
      html`After the docket it kept watch: <strong>${s.watchChecks}</strong> SonarQube re-checks.`
    }
    ${
      s.restarts > 0 &&
      html`It survived <strong>${plural(s.restarts, 'restart')}</strong> and resumed without redoing
        work.`
    }
    That is about <strong>${savedText}</strong> of security triage you did not have to do (at
    ${MINUTES_PER_TRIAGE} min per issue).
  </p>`;
}

/** Each agent's id in the run log, the name people see, and its job. */
const AGENT_ROLES: readonly (readonly [string, string, string])[] = [
  ['bailiff', 'Issue Fetcher', 'Fetches the security issues from SonarQube and opens the cases'],
  [
    'investigator',
    'Investigator',
    'Reads the flagged code, its callers and the rule; builds the case file',
  ],
  [
    'prosecutor',
    'Prosecutor',
    'Argues the strongest honest case that it can be exploited, or concedes',
  ],
  ['defender', 'Defender', 'Argues why it is safe in this code'],
  ['judge', 'Judge', 'Weighs both sides and rules EXPLOITABLE, SAFE or UNSURE'],
  ['fixer', 'Fixer (Tirion)', 'Tirion writes a fix and opens a pull request'],
  ['verifier', 'Verifier', 'Merges only if the SonarQube quality gate passes'],
  ['clerk', 'Recorder', 'Files the verdict and the precedent for a human to approve'],
  ['reporter', 'Reporter', 'Writes this report'],
];

/** Who worked tonight: every agent, its job, and the model it ran on. */
function roster(view: RunView): Child {
  const work = new Map(view.stats.agents.map((a) => [a.agent, a]));
  const rows = AGENT_ROLES.map(([agent, name, role]) => {
    const used = work.get(agent);
    let model = 'code, no AI';
    if (agent === 'fixer') model = 'Tirion';
    else if (used !== undefined)
      model = `${used.models.join(', ')} · ${plural(used.calls, 'call')}`;
    return html`<tr>
      <th scope="row">Agent ${name}</th>
      <td>${role}</td>
      <td><code>${model}</code></td>
    </tr>`;
  });
  return html`<section id="agents" aria-labelledby="agents-title">
    <h2 id="agents-title">Who worked tonight</h2>
    <p class="intro">Omega agents, one job each. Only the Fixer changes code.</p>
    <table class="roster">
      <thead>
        <tr>
          <th scope="col">Agent</th>
          <th scope="col">Job</th>
          <th scope="col">Ran on</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </section>`;
}

/** The call to action: what to decide, and how many. */
function ctaText(report: Report): string {
  const h = report.headline;
  const open = h.hungJuries + h.needsHuman;
  if (h.ruledSafe === 0 && open === 0) return 'See the GitHub docket issue';
  const parts = [];
  if (h.ruledSafe > 0) parts.push(`approve ${plural(h.ruledSafe, 'SAFE verdict')}`);
  if (open > 0) parts.push(`decide ${plural(open, 'open case')}`);
  return `On GitHub: ${parts.join(', ')} →`;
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
  const named = hasRuleTitle(c.rule);
  return html`<li class="card ${c.outcome}">
    <p class="tag">${OUTCOME_LABELS[c.outcome]}</p>
    <h3><a href="${c.page}">${named ? ruleTitle(c.rule) : c.title}</a></h3>
    ${named && html`<p class="sonar-says">SonarQube: “${c.title}”</p>`} ${meta(c)}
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
      ${nightStrip(view, report, links)}
      <p class="pledge">
        Agents marked nothing safe on their own: every SAFE verdict waits for your click.
      </p>
      <p><a class="cta" href="${docketUrl(links)}">${ctaText(report)}</a></p>
    </header>
    ${statGrid(report)} ${sections(view).map((s) => section(s, links))} ${roster(view)}
    ${precedentTeaser(view.precedents)}`;
  return page({ title: `Night Court docket ${view.date}`, root: '', sample: report.sample }, body);
}
