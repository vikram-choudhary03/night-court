import { hasRuleTitle, ruleTitle } from '../sonar/ruleTitles.js';
import { meteogram } from './charts.js';
import { html, type Child } from './html.js';
import { duration, link, page, percent } from './layout.js';
import { docketUrl, prUrl, sonarPrUrl, type LinkConfig } from './links.js';
import type { CaseView, Outcome, RunView } from './model.js';
import { OPEN_REASON_LABELS, type Trouble, type TroubleKind } from './night.js';
import { withOutcome } from './report.js';
import { oneLine } from './sanitize.js';
import type { Report } from './schema.js';

export const OUTCOME_LABELS: Readonly<Record<Outcome, string>> = {
  fixed: 'Fixed',
  safe: 'Ruled safe',
  hung: 'Hung jury',
  needs_human: 'Needs you',
};

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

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

const SEVERITY_RANK: Readonly<Record<string, number>> = {
  BLOCKER: 0,
  HIGH: 1,
  CRITICAL: 1,
  MEDIUM: 2,
  MAJOR: 2,
  LOW: 3,
  MINOR: 3,
  INFO: 4,
};

const rank = (c: CaseView): number => SEVERITY_RANK[c.severity ?? ''] ?? 5;

/** Most severe first; among equals, the most confident first. */
export const bySeverity = (a: CaseView, b: CaseView): number =>
  rank(a) - rank(b) || (b.confidence ?? 0) - (a.confidence ?? 0);

/** A CSS-safe class for a severity, e.g. `sev-high`. */
const severityClass = (severity: string | null): string =>
  `sev-${(severity ?? '').toLowerCase().replace(/[^a-z]/g, '') || 'unknown'}`;

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export const outagesOf = (view: RunView): number =>
  view.night.troubles
    .filter((t) => t.kind === 'model_busy' || t.kind === 'quota')
    .reduce((sum, t) => sum + t.count, 0);

/**
 * The forecast: the night in one line, from report.json numbers only (same sky as the GitHub
 * issue). It never claims "nothing exploitable": open cases may still be.
 */
function forecast(report: Report): Child {
  const h = report.headline;
  const fixed = h.fixesMerged;
  const open = h.hungJuries + h.needsHuman;
  const needYou = `${open} ${open === 1 ? 'needs' : 'need'} you`;
  // The sky word gets a line of its own, like a forecast board.
  const sky = (word: string, rest: string) =>
    html`<span class="sky">${word}</span> <span class="sky-rest">${rest}</span>`;
  if (fixed > 0) {
    return open > 0
      ? `${fixed} fixed overnight, ${needYou}.`
      : sky('Clear.', `${fixed} fixed overnight.`);
  }
  return open > 0 ? sky('Overcast.', `No fixes, ${needYou}.`) : sky('Clear.', 'Nothing needs you.');
}

function figure(value: number, label: string, tone: string): Child {
  return html`<span class="fig ${tone}${value === 0 ? ' zero' : ''}"
    ><span class="fig-n">${value}</span> <span class="fig-l">${label}</span></span
  >`;
}

/** The three numbers that matter, set as one sentence. */
function outcome(report: Report): Child {
  const h = report.headline;
  const open = h.hungJuries + h.needsHuman;
  return html`<p class="outcome">
    ${figure(h.fixesMerged, 'fixed', 'fixed')}<span class="sep" aria-hidden="true">·</span
    >${figure(h.ruledSafe, 'safe', 'safe')}<span class="sep" aria-hidden="true">·</span
    >${figure(open, open === 1 ? 'needs you' : 'need you', 'needs')}
  </p>`;
}

function hero(view: RunView, report: Report, links: LinkConfig): Child {
  const h = report.headline;
  const waiting = h.ruledSafe + h.hungJuries + h.needsHuman;
  const troubles = view.night.troubles.length;
  const s = view.stats;
  const span = `${IST_TIME.format(new Date(s.startedAt))}–${istTime(s.endedAt)}`;
  return html`<header class="hero">
    <p class="where">Overnight in <strong>${links.repo}</strong> · ${span}</p>
    <h1>${forecast(report)}</h1>
    ${outcome(report)}
    <p class="actions">
      <a class="button" href="${docketUrl(links)}"
        >${waiting > 0 ? `Review ${waiting} on GitHub` : 'Open the docket on GitHub'}</a
      >
      ${troubles > 0 && html`<a class="quiet" href="#warnings">What went wrong (${troubles})</a>`}
    </p>
    <p class="promise">Nothing is closed without your click.</p>
  </header>`;
}

/** One muted line of run facts under the chart. */
function runFacts(view: RunView, report: Report): Child {
  const h = report.headline;
  const down = h.downSeconds || view.night.downSeconds;
  const outages = outagesOf(view);
  const tokens = COMPACT.format(h.inputTokens + h.outputTokens);
  const caught = view.night.caughtOnWatch;
  const facts = [
    `${duration(Math.max(0, h.durationSeconds - down))} awake`,
    down > 0 && `offline ${duration(down)}`,
    h.restarts > 0 && `${plural(h.restarts, 'restart')}, resumed from checkpoint`,
    outages > 0 && `${plural(outages, 'model outage')} survived`,
    view.stats.watchChecks > 0 && `${plural(view.stats.watchChecks, 'keep-watch check')}`,
    caught > 0 && `${plural(caught, 'new finding')} caught on watch`,
    h.costUsd === null ? `${tokens} AI tokens` : `$${h.costUsd.toFixed(2)} for ${tokens} tokens`,
    `${h.agentsMarkedSafe} findings closed by an agent`,
  ].filter((f): f is string => typeof f === 'string');
  return html`<p class="facts-line">${facts.join(' · ')}</p>`;
}

function nightSection(view: RunView, report: Report): Child {
  const chart = meteogram(view.night, view.stats.startedAt, view.stats.endedAt);
  return html`<section id="night" aria-labelledby="night-title">
    <h2 id="night-title">The night</h2>
    ${
      chart !== null &&
      html`<div class="chart" tabindex="0" role="region" aria-label="Chart of the night">
        ${chart}
      </div>`
    }
    ${runFacts(view, report)}
  </section>`;
}

export type Level = 'red' | 'amber' | 'yellow';

export const TROUBLE_LEVELS: Readonly<Record<TroubleKind, Level>> = {
  hung: 'red',
  gate_failed: 'red',
  unreadable: 'amber',
  one_sided: 'amber',
  restart: 'amber',
  not_reached: 'amber',
  model_busy: 'yellow',
  quota: 'yellow',
  sonar_unreachable: 'yellow',
};

function warning(t: Trouble): Child {
  const level = TROUBLE_LEVELS[t.kind];
  return html`<li class="warning ${level}">
    <span class="level">${level[0]?.toUpperCase()}${level.slice(1)}</span>
    <span class="warning-count" aria-label="${plural(t.count, 'time')}">${t.count}</span>
    <div class="warning-text">
      <p class="warning-title">${t.title}</p>
      <p class="warning-did">What the court did: ${t.handled}</p>
    </div>
  </li>`;
}

function warnings(view: RunView): Child {
  const list = view.night.troubles;
  return html`<section id="warnings" aria-labelledby="warnings-title">
    <h2 id="warnings-title">Warnings <span class="count">${list.length}</span></h2>
    <p class="lede">What went wrong tonight, straight from the run log.</p>
    ${
      list.length === 0
        ? html`<p class="empty">Nothing went wrong. Suspicious, but true: it is all in the log.</p>`
        : html`<ol class="warnings">
            ${list.map(warning)}
          </ol>`
    }
  </section>`;
}

export function where(c: CaseView): string | null {
  return c.file === null ? null : `${c.file}${c.line === null ? '' : `:${c.line}`}`;
}

export function caseName(c: CaseView): string {
  return hasRuleTitle(c.rule) ? ruleTitle(c.rule) : c.title;
}

/** The judge's own words for an open case, without the court's override preamble. */
export function openWhy(c: CaseView): string {
  const overridden = /^UNSURE because ([^.]+)\. The judge had said (\w+): (.*)$/s.exec(c.reasoning);
  if (overridden !== null) {
    const [, , leaned = '', rest = ''] = overridden;
    return `The judge leaned ${leaned}: ${rest}`;
  }
  if (c.reasoning.startsWith('UNSURE: the judge gave no valid ruling')) {
    return 'No ruling could be read. The case file and both arguments are on the case page.';
  }
  return c.reasoning;
}

export function severityWord(severity: string | null): string {
  if (severity === null) return 'No severity';
  return `${severity[0] ?? ''}${severity.slice(1).toLowerCase()}`;
}

function caseRow(c: CaseView, chip: Child, why: string, extra: Child = null): Child {
  const at = where(c);
  return html`<li class="case ${c.outcome}">
    <span class="dot ${severityClass(c.severity)}" aria-hidden="true"></span>
    <div class="case-main">
      <a class="case-title" href="${c.page}">${caseName(c)}</a>
      <p class="case-meta">
        <span>${severityWord(c.severity)}</span>${at !== null && html` <code>${at}</code>`}
      </p>
      ${
        why !== '' &&
        html`<details class="why">
          <summary>Why</summary>
          <p>${oneLine(why, 280)}</p>
        </details>`
      }
      ${extra}
    </div>
    ${chip}
  </li>`;
}

function openRow(view: RunView, c: CaseView): Child {
  const reason = view.night.openReasons[c.id];
  const chip =
    reason !== undefined && html`<span class="chip ${reason}">${OPEN_REASON_LABELS[reason]}</span>`;
  return caseRow(c, chip, openWhy(c));
}

function safeRow(c: CaseView): Child {
  const chip =
    c.confidence !== null &&
    html`<span class="chip sure" title="Judge’s confidence">${percent(c.confidence)} sure</span>`;
  return caseRow(c, chip, c.reasoning);
}

function fixedRow(c: CaseView, links: LinkConfig): Child {
  const proof =
    c.mergedPr !== null &&
    html`<p class="case-proof">
      ${link(prUrl(links, c.mergedPr), `PR #${c.mergedPr} merged`)} ·
      ${link(sonarPrUrl(links, c.mergedPr), 'SonarQube gate passed')}
    </p>`;
  return caseRow(c, html`<span class="chip fixed">Fixed by Tirion</span>`, c.reasoning, proof);
}

/** Long lists show the first few; the rest fold away (no script: a plain `<details>`). */
const SHOWN_ROWS = 6;
const FOLD_AFTER = 8;

function rows(items: Child[]): Child {
  if (items.length <= FOLD_AFTER) {
    return html`<ul class="cases">
      ${items}
    </ul>`;
  }
  const rest = items.slice(SHOWN_ROWS);
  return html`<ul class="cases">
      ${items.slice(0, SHOWN_ROWS)}
    </ul>
    <details class="more">
      <summary>Show ${rest.length} more</summary>
      <ul class="cases">
        ${rest}
      </ul>
    </details>`;
}

function group(id: string, title: string, items: Child[], empty: string): Child {
  return html`<section class="group ${id}" id="${id}" aria-labelledby="${id}-title">
    <h3 id="${id}-title">${title} <span class="count">${items.length}</span></h3>
    ${items.length === 0 ? html`<p class="empty">${empty}</p>` : rows(items)}
  </section>`;
}

function outlook(view: RunView, report: Report, links: LinkConfig): Child {
  const open = [...withOutcome(view, 'hung'), ...withOutcome(view, 'needs_human')].sort(bySeverity);
  const safe = withOutcome(view, 'safe').sort(bySeverity);
  const fixed = withOutcome(view, 'fixed');
  const noFix =
    report.headline.hungJuries > 0
      ? 'No fix made it through the SonarQube gate tonight.'
      : 'No fixes were merged tonight.';
  return html`<section id="outlook" aria-labelledby="outlook-title">
    <h2 id="outlook-title">Today’s outlook</h2>
    <p class="lede">Your decisions, most severe first. Approve or reopen them on GitHub.</p>
    ${group(
      'needs-you',
      'Needs you',
      open.map((c) => openRow(view, c)),
      'Nothing is waiting on a judgement call.',
    )}
    ${group('ruled-safe', 'Ruled safe', safe.map(safeRow), 'No case was ruled safe.')}
    ${
      fixed.length === 0
        ? html`<p class="empty no-fix">${noFix}</p>`
        : group(
            'fixed',
            'Fixed',
            fixed.map((c) => fixedRow(c, links)),
            '',
          )
    }
  </section>`;
}

/**
 * The court as a line diagram (transit-map rules: 45° and 90° only). Main line left to right, then
 * it forks at the Judge: exploitable goes up to Tirion and the gate, safe or unsure goes down to you.
 */
function routeMap(): Child {
  const station = (x: number, y: number, label: string, below = true) =>
    html`<g class="station">
      <circle cx="${x}" cy="${y}" r="7" />
      <text x="${x}" y="${below ? y + 28 : y - 16}" text-anchor="middle">${label}</text>
    </g>`;
  return html`<svg
    class="route"
    viewBox="0 0 980 170"
    role="img"
    aria-label="How the court works: Fetch, Investigate, Prosecute and Defend argue, Judge rules. Exploitable goes to a Tirion fix, then the SonarQube gate, then merge. Safe or unsure goes to you."
  >
    <path class="line main" d="M40 85H540" />
    <path class="line up" d="M540 85L585 40H930" />
    <path class="line down" d="M540 85L585 130H930" />
    ${station(40, 85, 'Fetch')} ${station(165, 85, 'Investigate')}
    <g class="station interchange">
      <rect x="268" y="76" width="124" height="18" rx="9" />
      <text x="330" y="113" text-anchor="middle">Prosecute ⇄ Defend</text>
    </g>
    ${station(480, 85, 'Judge')}
    <text class="branch" x="604" y="64">exploitable</text>
    <text class="branch" x="604" y="116">safe or unsure</text>
    ${station(680, 40, 'Tirion fix', false)} ${station(805, 40, 'SonarQube gate', false)}
    ${station(930, 40, 'Merge', false)}
    <g class="station terminal">
      <circle cx="930" cy="130" r="10" />
      <text x="930" y="161" text-anchor="middle">You</text>
    </g>
  </svg>`;
}

/** Each agent's id in the run log and the name people see. */
export const AGENT_NAMES: readonly (readonly [string, string])[] = [
  ['bailiff', 'Issue Fetcher'],
  ['investigator', 'Investigator'],
  ['prosecutor', 'Prosecutor'],
  ['defender', 'Defender'],
  ['judge', 'Judge'],
  ['fixer', 'Fixer'],
  ['verifier', 'Verifier'],
  ['clerk', 'Recorder'],
  ['reporter', 'Reporter'],
];

function crew(view: RunView): Child {
  const work = new Map(view.stats.agents.map((a) => [a.agent, a]));
  const items = AGENT_NAMES.map(([agent, name]) => {
    const used = work.get(agent);
    let model = 'code, no AI';
    if (agent === 'fixer') model = 'Tirion';
    else if (used !== undefined)
      model = `${used.models.join(', ')} · ${plural(used.calls, 'call')}`;
    return html`<div>
      <dt>${name}</dt>
      <dd>${model}</dd>
    </div>`;
  });
  return html`<details class="more crew">
    <summary>Which model each agent ran on</summary>
    <dl>${items}</dl>
  </details>`;
}

function howItWorks(view: RunView): Child {
  return html`<section id="how" aria-labelledby="how-title">
    <h2 id="how-title">How the court works</h2>
    <p class="lede">Both sides argue before any verdict. Only the gate can merge a fix.</p>
    <div class="route-wrap" tabindex="0" role="region" aria-label="Pipeline diagram">
      ${routeMap()}
    </div>
    ${crew(view)}
  </section>`;
}

export function docketPage(view: RunView, report: Report, links: LinkConfig): string {
  const body = html`${hero(view, report, links)} ${nightSection(view, report)} ${warnings(view)}
  ${outlook(view, report, links)} ${howItWorks(view)}`;
  return page(
    { title: `Night Court · ${view.date}`, root: '', sample: report.sample, date: view.date },
    body,
  );
}
