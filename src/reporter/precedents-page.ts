import { html } from './html.js';
import { page } from './layout.js';
import type { RunView } from './model.js';

export function precedentsPage(view: RunView, sample: boolean): string {
  const rows = view.precedents.map(
    (p) =>
      html`<tr>
        <th scope="row">${p.id}</th>
        <td><code>${p.ruleKey}</code></td>
        <td>${p.pattern}</td>
        <td>${p.verdict}</td>
        <td><span class="pill">${p.status}</span></td>
        <td>${p.summary}${p.overrules !== undefined && ` (overrules ${p.overrules})`}</td>
      </tr>`,
  );
  const table =
    rows.length === 0
      ? html`<p class="empty">No precedents yet.</p>`
      : html`<div class="scroll" tabindex="0">
          <table>
            <caption>
              Rulings the court may cite. Only ratified ones have been confirmed by a human.
            </caption>
            <thead>
              <tr>
                <th scope="col">Id</th>
                <th scope="col">Rule</th>
                <th scope="col">Pattern</th>
                <th scope="col">Verdict</th>
                <th scope="col">Status</th>
                <th scope="col">Situation</th>
              </tr>
            </thead>
            <tbody>
              ${rows}
            </tbody>
          </table>
        </div>`;
  const body = html`<header class="hero">
      <h1>Precedents</h1>
      <p class="lede">Past rulings the court may cite, as of ${view.date}.</p>
    </header>
    <section class="table-section">${table}</section>`;
  return page(
    { title: `Night Court precedents ${view.date}`, root: '', sample, date: view.date },
    body,
  );
}
