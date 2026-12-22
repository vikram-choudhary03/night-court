import type { Case, Ruling } from '../contracts/index.js';

export interface TaskInput {
  case: Case;
  ruling: Ruling;
  /** Evidence gathered earlier in the case (investigator/prosecutor/defender summaries). */
  evidence?: string;
  /** SonarQube rule description for `case.rule`. */
  ruleDescription?: string;
  /** Why an earlier fix attempt was rejected (verifier or appeal). */
  appealEvidence?: string;
}

const INSTRUCTIONS =
  'Make the smallest fix that resolves the issue and keep behaviour unchanged. Add or adjust a test ' +
  'if feasible, and run the relevant pytest. Do not push and do not open a pull request.';

export function buildTaskText(input: TaskInput): string {
  const { case: c, ruling } = input;
  const lines = [
    `Fix SonarQube issue ${c.sonarIssueKey} (rule ${c.rule}, severity ${c.severity}) in ${c.file}${
      c.line === undefined ? '' : `:${c.line}`
    }.`,
    `Issue message: ${c.message}`,
  ];
  if (input.ruleDescription) lines.push('', 'Rule description:', input.ruleDescription);
  lines.push(
    '',
    `Court ruling: ${ruling.verdict} (pattern ${ruling.pattern}, confidence ${ruling.confidence}).`,
    ruling.reasoning,
  );
  if (input.evidence) lines.push('', 'Evidence:', input.evidence);
  if (input.appealEvidence) {
    lines.push(
      '',
      'A previous fix was appealed. Take this evidence into account:',
      input.appealEvidence,
    );
  }
  lines.push('', INSTRUCTIONS);
  return lines.join('\n');
}

/** Resume prompt: a new turn that restates the task, because resume does not continue the cut-off turn. */
export function buildResumeText(input: TaskInput): string {
  return [
    'You were interrupted. Continue the task below from where you stopped and finish it; if it is',
    'already done, verify the change and say so.',
    '',
    buildTaskText(input),
  ].join('\n');
}

export function branchFor(sonarIssueKey: string): string {
  return `nightcourt/issue-${sonarIssueKey}`;
}

export function prTitle(c: Case): string {
  return `fix(security): ${c.rule} in ${c.file} [night-court #${c.id}]`;
}

export function prBody(c: Case, ruling: Ruling): string {
  return [
    `Night Court case #${c.id} (SonarQube issue ${c.sonarIssueKey}, rule ${c.rule}).`,
    '',
    `## Ruling: ${ruling.verdict}`,
    `Pattern: ${ruling.pattern}, confidence ${ruling.confidence}.`,
    '',
    ruling.reasoning,
    ...(ruling.citedPrecedents.length > 0
      ? ['', `Cited precedents: ${ruling.citedPrecedents.join(', ')}`]
      : []),
  ].join('\n');
}
