import { OUTCOME_LABELS } from './docket-page.js';
import { html, type Child } from './html.js';
import { link, page, percent } from './layout.js';
import { prUrl, sonarIssueUrl, sonarPrUrl, type LinkConfig } from './links.js';
import type { ArgumentView, CaseView, RunView, Snippet } from './model.js';

function code(snippet: Snippet | null): Child {
  if (snippet === null || snippet.code === '') return null;
  return html`<figure>
    <figcaption>${snippet.file}, lines ${snippet.startLine}–${snippet.endLine}</figcaption>
    <pre tabindex="0"><code>${snippet.code}</code></pre>
  </figure>`;
}

function argument(a: ArgumentView): Child {
  const title = a.side === 'prosecution' ? '⚔️ Prosecution' : '🛡️ Defence';
  return html`<article class="side ${a.side}">
    <h3>${title}</h3>
    <ul>
      ${a.claims.map((claim) => html`<li>${claim}</li>`)}
    </ul>
    ${a.attackPath !== null && html`<p><strong>Attack path:</strong> ${a.attackPath}</p>`}
    ${a.evidenceRefs.length > 0 && html`<p class="meta">Cites ${a.evidenceRefs.join(', ')}</p>`}
  </article>`;
}

function fact(label: string, value: Child): Child {
  return html`<div>
    <dt>${label}</dt>
    <dd>${value}</dd>
  </div>`;
}

function ruling(c: CaseView): Child {
  return html`<section aria-labelledby="ruling-title" class="card ${c.outcome}">
    <h2 id="ruling-title">⚖️ Ruling</h2>
    <dl class="facts">
      ${fact('Outcome', OUTCOME_LABELS[c.outcome])} ${fact('Verdict', c.verdict ?? 'not reached')}
      ${fact('Confidence', c.confidence === null ? 'not recorded' : percent(c.confidence))}
      ${fact('Pattern', c.pattern ?? 'not recorded')}
      ${fact('Precedents', c.citedPrecedents.join(', ') || 'none')}
    </dl>
    <p>${c.reasoning || 'No reasoning was recorded.'}</p>
  </section>`;
}

function links(c: CaseView, config: LinkConfig): Child {
  const issue = c.sonarIssueKey === null ? null : sonarIssueUrl(config, c.sonarIssueKey);
  const items = [
    issue !== null && html`<li>${link(issue, 'SonarQube issue')}</li>`,
    c.prNumbers.map(
      (n) =>
        html`<li>
          ${link(prUrl(config, n), `Pull request #${n}`)} ·
          ${link(sonarPrUrl(config, n), 'SonarQube analysis')}
          ${n === c.mergedPr && html`<span class="pill">passed</span>`}
        </li>`,
    ),
  ];
  if (issue === null && c.prNumbers.length === 0) return null;
  return html`<section aria-labelledby="links-title">
    <h2 id="links-title">Proof</h2>
    <ul>
      ${items}
    </ul>
  </section>`;
}

function evidence(c: CaseView): Child {
  const items = c.evidence.map(
    (item) =>
      html`<li>
        <p><strong>${item.id}</strong> <span class="pill">${item.kind}</span> ${item.summary}</p>
        ${code(item.snippet)}
      </li>`,
  );
  return html`<section aria-labelledby="evidence-title">
    <h2 id="evidence-title">🔍 Evidence</h2>
    ${code(c.flagged)}
    ${
      items.length === 0
        ? html`<p class="empty">No evidence file was stored for this case.</p>`
        : html`<ul class="plain">
            ${items}
          </ul>`
    }
  </section>`;
}

export function casePage(view: RunView, c: CaseView, config: LinkConfig, sample: boolean): string {
  const where = c.file === null ? '' : ` · ${c.file}${c.line === null ? '' : `:${c.line}`}`;
  const sides =
    c.arguments.length === 0
      ? html`<p class="empty">No arguments were recorded.</p>`
      : html`<div class="sides">${c.arguments.map(argument)}</div>`;
  const body = html`<header class="hero">
      <p class="kicker">${c.id} · ${c.rule}${where}</p>
      <h1>${c.title}</h1>
      <p class="tag ${c.outcome}">${OUTCOME_LABELS[c.outcome]}</p>
    </header>
    ${ruling(c)} ${links(c, config)}
    <section aria-labelledby="arguments-title">
      <h2 id="arguments-title">Arguments</h2>
      ${sides}
    </section>
    ${evidence(c)}
    <section aria-labelledby="timeline-title">
      <h2 id="timeline-title">Court minutes</h2>
      <ol class="timeline">
        ${c.timeline.map(
          (entry) =>
            html`<li>
              <time datetime="${entry.at}">${entry.at.slice(11, 19)} UTC</time>
              <strong>${entry.agent}</strong> ${entry.summary}
            </li>`,
        )}
      </ol>
    </section>`;
  return page({ title: `${c.id}: ${c.title} · ${view.date}`, root: '../', sample }, body);
}
