/**
 * The morning desk: the night's cases sorted into piles (your call, looks safe, fixed) and, inside
 * each pile, folded into one ledger row per rule, so 14 "Weak hash" findings read as one decision
 * with a count instead of 14 identical rows. Pure; the page only renders what this returns.
 */
import type { CaseView, RunView } from '../../../src/reporter/model.js';
import { OPEN_REASON_LABELS, type OpenReason } from '../../../src/reporter/night.js';
import { hasRuleTitle, ruleTitle } from '../../../src/sonar/ruleTitles.js';
import { disclosureFor, type Disclosures } from './disclosures';

export type PileKind = 'call' | 'safe' | 'fixed';
export type Tier = 'high' | 'medium' | 'low';
export type Lean = 'safe' | 'exploitable';

export interface DeskCase {
  c: CaseView;
  tier: Tier;
  /** file:line, or null when the case has no location. */
  at: string | null;
  /** Why it waits for a person (your call only). */
  reason: string | null;
  /** The same reason in a word or two, for the row's stamp. */
  reasonShort: string | null;
  /** Which way the judge leaned before the court overrode it (your call only), if known. */
  lean: Lean | null;
  /** Whole-percent confidence, or null. */
  confidencePct: number | null;
  /** The disclosure note when the flagged file was planted by us, else null. */
  planted: string | null;
}

export interface DeskGroup {
  /** Stable id for anchors: pile plus rule. */
  id: string;
  rule: string;
  title: string;
  cases: DeskCase[];
  tiers: Record<Tier, number>;
  /** One line on why: the leading open reason, or the average confidence. */
  summary: string;
  /** The reason most cases share (your call only); case lines repeat only reasons that differ. */
  leadReason: string | null;
  /** Whether any case in the group sits in a planted file. */
  planted: boolean;
  /** How many cases the judge leaned exploitable on (your call): these come first. */
  leanedExploitable: number;
}

export interface DeskPile {
  kind: PileKind;
  count: number;
  groups: DeskGroup[];
}

export interface Desk {
  total: number;
  call: DeskPile;
  safe: DeskPile;
  fixed: DeskPile;
}

/** Worst first. Unknown severities sort after INFO. */
const SEVERITY_RANK: Readonly<Record<string, number>> = {
  BLOCKER: 0,
  CRITICAL: 1,
  HIGH: 1,
  MAJOR: 2,
  MEDIUM: 2,
  MINOR: 3,
  LOW: 3,
  INFO: 4,
};

export function severityRank(severity: string | null): number {
  return severity === null ? 5 : (SEVERITY_RANK[severity.toUpperCase()] ?? 5);
}

/** SonarQube's severities folded into the three the desk shows. */
export function tierOf(severity: string | null): Tier {
  const rank = severityRank(severity);
  return rank <= 1 ? 'high' : rank === 2 ? 'medium' : 'low';
}

export function pileOf(c: CaseView): PileKind {
  if (c.outcome === 'safe') return 'safe';
  if (c.outcome === 'fixed') return 'fixed';
  return 'call';
}

/** The row name: the rule's plain-English title, else the first case's own title. */
export function groupTitle(rule: string, first: CaseView): string {
  return hasRuleTitle(rule) ? ruleTitle(rule) : first.title.trim().replace(/\.$/, '');
}

/** Stamp-sized names for the open reasons. */
export const SHORT_REASONS: Readonly<Record<OpenReason, string>> = {
  unreadable: 'Unreadable',
  one_sided: 'One-sided',
  conceded: 'Conceded',
  no_attack_path: 'No attack path',
  low_confidence: 'Low confidence',
  court_unsure: 'Unsure',
  hung: 'Hung jury',
  not_reached: 'No ruling',
  fix_failed: 'Fix failed',
};

function reasonOf(
  id: string,
  reasons: Readonly<Record<string, string>>,
): { label: string; short: string } | null {
  const reason = reasons[id];
  if (reason === undefined || !Object.hasOwn(OPEN_REASON_LABELS, reason)) return null;
  const key = reason as OpenReason;
  return { label: OPEN_REASON_LABELS[key], short: SHORT_REASONS[key] };
}

/** The judge's own verdict from an overridden ruling: "...The judge had said EXPLOITABLE: ...". */
export function leanOf(c: Pick<CaseView, 'reasoning'>): Lean | null {
  const said = /The judge had said (SAFE|EXPLOITABLE)\b/.exec(c.reasoning)?.[1];
  return said === 'SAFE' ? 'safe' : said === 'EXPLOITABLE' ? 'exploitable' : null;
}

/** A path split after each slash, so it can wrap only between folders. */
export function pathParts(path: string): string[] {
  return path.split(/(?<=\/)/);
}

/** The value most items share; ties go to the one seen first. */
function mostCommon(values: readonly string[]): { value: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: { value: string; count: number } | null = null;
  for (const [value, count] of counts) {
    if (best === null || count > best.count) best = { value, count };
  }
  return best;
}

/** "One-sided hearing" when every case shares it, else "One-sided hearing · 2 of 4". */
export function callSummary(reasons: readonly (string | null)[]): {
  summary: string;
  lead: string | null;
} {
  const known = reasons.filter((r): r is string => r !== null);
  const top = mostCommon(known);
  if (top === null) return { summary: 'Waiting for a person', lead: null };
  if (top.count === reasons.length) return { summary: top.value, lead: top.value };
  return { summary: `${top.value} · ${top.count} of ${reasons.length}`, lead: top.value };
}

/** "≈96% sure" from the cases' confidences. */
export function safeSummary(confidences: readonly (number | null)[]): string {
  const known = confidences.filter((v): v is number => v !== null);
  if (known.length === 0) return 'Judged safe';
  const mean = known.reduce((sum, v) => sum + v, 0) / known.length;
  return `≈${Math.round(mean * 100)}% sure`;
}

function caseOrder(a: DeskCase, b: DeskCase): number {
  return (
    Number(b.lean === 'exploitable') - Number(a.lean === 'exploitable') ||
    severityRank(a.c.severity) - severityRank(b.c.severity) ||
    (a.at ?? '').localeCompare(b.at ?? '', 'en', { numeric: true })
  );
}

const worst = (g: DeskGroup): number => Math.min(...g.cases.map((d) => severityRank(d.c.severity)));

/**
 * What the reader must do first: rows where the judge leaned exploitable, then the most severe,
 * then the bigger one, then by name.
 */
function groupOrder(a: DeskGroup, b: DeskGroup): number {
  return (
    Number(b.leanedExploitable > 0) - Number(a.leanedExploitable > 0) ||
    worst(a) - worst(b) ||
    b.cases.length - a.cases.length ||
    a.title.localeCompare(b.title, 'en')
  );
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function buildPile(
  kind: PileKind,
  cases: readonly CaseView[],
  reasons: Readonly<Record<string, string>>,
  disclosures?: Disclosures,
): DeskPile {
  const byRule = new Map<string, CaseView[]>();
  for (const c of cases) {
    if (pileOf(c) !== kind) continue;
    const list = byRule.get(c.rule) ?? [];
    list.push(c);
    byRule.set(c.rule, list);
  }
  const groups: DeskGroup[] = [];
  for (const [rule, list] of byRule) {
    const first = list[0];
    if (first === undefined) continue;
    const items = list
      .map((c): DeskCase => {
        const reason = kind === 'call' ? reasonOf(c.id, reasons) : null;
        return {
          c,
          tier: tierOf(c.severity),
          at: c.file === null ? null : `${c.file}${c.line === null ? '' : `:${c.line}`}`,
          reason: reason?.label ?? null,
          reasonShort: reason?.short ?? null,
          lean: kind === 'call' ? leanOf(c) : null,
          confidencePct: c.confidence === null ? null : Math.round(c.confidence * 100),
          planted: disclosureFor(c.file, disclosures),
        };
      })
      .sort(caseOrder);
    const tiers: Record<Tier, number> = { high: 0, medium: 0, low: 0 };
    for (const item of items) tiers[item.tier] += 1;
    const call = callSummary(items.map((d) => d.reason));
    groups.push({
      id: `${kind}-${slug(rule)}`,
      rule,
      title: groupTitle(rule, first),
      cases: items,
      tiers,
      summary: kind === 'call' ? call.summary : safeSummary(list.map((c) => c.confidence)),
      leadReason: kind === 'call' ? call.lead : null,
      planted: items.some((d) => d.planted !== null),
      leanedExploitable: items.filter((d) => d.lean === 'exploitable').length,
    });
  }
  groups.sort(groupOrder);
  return { kind, count: groups.reduce((n, g) => n + g.cases.length, 0), groups };
}

export function buildDesk(view: Pick<RunView, 'cases' | 'night'>, disclosures?: Disclosures): Desk {
  const reasons = view.night.openReasons;
  return {
    total: view.cases.length,
    call: buildPile('call', view.cases, reasons, disclosures),
    safe: buildPile('safe', view.cases, reasons, disclosures),
    fixed: buildPile('fixed', view.cases, reasons, disclosures),
  };
}

/** The one line under "Your desk". */
export function deskLine(desk: Desk): string {
  const open = desk.call.count + desk.safe.count;
  if (open === 0) {
    return desk.total === 0 ? 'Nothing on the desk this morning.' : 'Nothing waits for you.';
  }
  const decisions = `${open} ${open === 1 ? 'decision' : 'decisions'}.`;
  if (desk.call.count === 0) return `${decisions} Each takes a second: tick them on GitHub.`;
  if (desk.safe.count === 0) return `${decisions} Each needs a real look.`;
  if (desk.safe.count > desk.call.count) {
    return `${decisions} Most take a second: tick the safe ones on GitHub.`;
  }
  return `${decisions} ${desk.call.count} need a real look; tick the safe ones on GitHub.`;
}

/**
 * Proportional segments (percent, summing to 100) for the mini severity bar, with each one's
 * start, so it can be drawn as SVG geometry (the page's CSP forbids inline styles).
 */
export function tierShares(
  tiers: Record<Tier, number>,
): { tier: Tier; count: number; pct: number; x: number }[] {
  const total = tiers.high + tiers.medium + tiers.low;
  if (total === 0) return [];
  let x = 0;
  return (['high', 'medium', 'low'] as const)
    .filter((tier) => tiers[tier] > 0)
    .map((tier) => {
      const pct = (tiers[tier] / total) * 100;
      const share = { tier, count: tiers[tier], pct, x };
      x += pct;
      return share;
    });
}

/** "2 high, 1 medium" for screen readers and the bar's label. */
export function tierWords(tiers: Record<Tier, number>): string {
  return tierShares(tiers)
    .map((s) => `${s.count} ${s.tier}`)
    .join(', ');
}
