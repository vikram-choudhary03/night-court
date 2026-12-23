import type { CaseStep } from '../contracts/index.js';
import { ruleTitle } from '../sonar/ruleTitles.js';
import { FINAL_STATUSES, type DocketEntry } from './state.js';

export { ruleTitle };

/** Last path segment, e.g. `src/streamlink/plugins/nimotv.py` -> `nimotv.py`. */
export function shortFile(file: string | undefined): string {
  if (!file) return '-';
  return file.split('/').at(-1) ?? file;
}

const SEVERITY_SHORT: Readonly<Record<string, string>> = {
  BLOCKER: 'BLOCK',
  HIGH: 'HIGH',
  MEDIUM: 'MED',
  LOW: 'LOW',
  INFO: 'INFO',
};

export function severityShort(severity: string | undefined): string {
  return severity ? (SEVERITY_SHORT[severity] ?? severity) : '-';
}

const STAGE_LABELS: Readonly<Record<CaseStep, string>> = {
  intake: '… opening',
  investigate: '… investigating',
  argue: '… arguing',
  judge: '… judging',
  fix: '… Tirion fixing',
  verify: '… SonarQube gate',
  done: '… closing',
};

/** What a model or tool error means for a person watching, in a few words. */
export function plainFailure(reason: string): string {
  if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(reason)) return 'AI model daily limit reached';
  if (/\b503\b|high demand|overloaded|UNAVAILABLE/i.test(reason)) return 'AI model busy';
  if (/timed? ?out|timeout/i.test(reason)) return 'step timed out';
  const firstLine = reason.split('\n')[0]?.trim() ?? reason;
  return firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
}

/** Whether a case stopped without a verdict (an error parked it for a human). */
export function isPaused(entry: DocketEntry): boolean {
  return entry.status === 'needs_human' && entry.verdict === undefined;
}

/** The verdict column: the outcome for a finished case, the live stage for an open one. */
export function outcomeLabel(entry: DocketEntry): string {
  if (entry.status === 'fixed') return entry.prNumber ? `✓ FIXED #${entry.prNumber}` : '✓ FIXED';
  if (entry.status === 'hung_jury') return '✗ hung jury';
  if (isPaused(entry)) return '‖ paused';
  if (FINAL_STATUSES.has(entry.status)) {
    if (entry.verdict === 'SAFE') return '✓ SAFE';
    if (entry.verdict === 'UNSURE') return '? UNSURE';
    if (entry.verdict === 'EXPLOITABLE') return '! EXPLOITABLE';
    return 'closed';
  }
  if (entry.verdict === 'EXPLOITABLE' && entry.step !== 'fix' && entry.step !== 'verify') {
    return '! EXPLOITABLE';
  }
  return entry.step ? STAGE_LABELS[entry.step] : 'waiting';
}
