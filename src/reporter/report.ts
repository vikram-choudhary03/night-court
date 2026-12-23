import { docketUrl, prUrl, sonarPrUrl, type LinkConfig } from './links.js';
import type { CaseView, Outcome, RunView } from './model.js';
import { oneLine } from './sanitize.js';
import { ReportSchema, type Report } from './schema.js';

export const withOutcome = (view: RunView, outcome: Outcome): CaseView[] =>
  view.cases.filter((c) => c.outcome === outcome);

function caseRef(c: CaseView) {
  return {
    caseId: c.id,
    rule: c.rule,
    file: c.file,
    line: c.line,
    sonarIssueKey: c.sonarIssueKey,
    reasoning: oneLine(c.reasoning),
    page: c.page,
  };
}

/** The machine-readable summary of a run. Parsed against its own schema before anyone sees it. */
export function buildReport(view: RunView, links: LinkConfig, sample: boolean): Report {
  const safe = withOutcome(view, 'safe');
  const hung = withOutcome(view, 'hung');
  const needsHuman = withOutcome(view, 'needs_human');
  const fixed = withOutcome(view, 'fixed');
  return ReportSchema.parse({
    schemaVersion: 1,
    sample,
    runId: view.runId,
    date: view.date,
    docketUrl: docketUrl(links),
    headline: {
      ...view.stats,
      downSeconds: view.night.downSeconds,
      casesHeard: view.cases.length,
      fixesMerged: fixed.length,
      ruledSafe: safe.length,
      hungJuries: hung.length,
      needsHuman: needsHuman.length,
      agentsMarkedSafe: 0,
    },
    safeVerdicts: safe.map((c) => ({
      ...caseRef(c),
      confidence: c.confidence,
      precedentId: c.citedPrecedents[0] ?? null,
    })),
    hungJuries: hung.map(caseRef),
    needsHuman: needsHuman.map(caseRef),
    fixed: fixed.map((c) => ({
      ...caseRef(c),
      prNumber: c.mergedPr,
      prUrl: c.mergedPr === null ? null : prUrl(links, c.mergedPr),
      sonarUrl: c.mergedPr === null ? null : sonarPrUrl(links, c.mergedPr),
    })),
    troubles: view.night.troubles.map((t) => ({
      kind: t.kind,
      count: t.count,
      title: oneLine(t.title, 400),
      handled: oneLine(t.handled, 400),
    })),
  });
}
