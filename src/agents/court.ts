/**
 * The four court agents. Models propose; code checks: snippets are read from disk, citations must name
 * real evidence and precedents, and anything invalid or unsupported ends as UNSURE.
 */
import { createModel, loadModelConfig, ModelAvailability } from '../models/index.js';
import {
  CaseFileSchema,
  RulingSchema,
  type Argument,
  type Case,
  type CaseFile,
  type CodeLocation,
  type EvidenceItem,
  type Precedent,
  type Ruling,
} from '../contracts/index.js';
import {
  advocatePrompt,
  DEFENDER_INSTRUCTIONS,
  INVESTIGATOR_INSTRUCTIONS,
  investigatorPrompt,
  JUDGE_INSTRUCTIONS,
  judgePrompt,
  PROSECUTOR_INSTRUCTIONS,
} from './prompts.js';
import type { RepoReader } from './repo.js';
import { callAgent, type AgentOutcome, type LogFn, type ModelFactory } from './run.js';
import {
  defenseSchema,
  InvestigationSchema,
  prosecutionSchema,
  ruleKeyOf,
  rulingReplySchema,
  type Investigation,
} from './schemas.js';
import { createRepoTools } from './tools.js';
import { isWorkflowPath, workflowContext, workflowSummary } from './workflow.js';

/** Starts the only claim of an argument whose agent never gave a valid reply. */
export const NO_ARGUMENT = 'UNSURE: no valid argument was produced';
/** Below this confidence a verdict is not acted on. */
export const MIN_CONFIDENCE = 0.6;
const FLAGGED_CONTEXT_LINES = 5;
const INVESTIGATOR_MAX_TURNS = 12;

export interface CourtDeps {
  /** Read-only view of the target repository. */
  readonly repo: RepoReader;
  /** Receives every court event, including costs (e.g. `(e) => courtLogger.log(e)`). */
  readonly log: LogFn;
  /** Defaults to {@link defaultModelFactory}. */
  readonly createModel?: ModelFactory;
  /** SonarQube rule description; failures leave a note instead. */
  readonly ruleDescription?: (ruleKey: string) => Promise<string>;
  /** Told about the enlarged case file when the judge asked for more evidence. */
  readonly onMoreEvidence?: (caseFile: CaseFile) => unknown;
  /** Which models are out of quota; pass one per run. */
  readonly availability?: ModelAvailability | undefined;
  /** Waits before a model is asked again; injectable for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface CourtAgents {
  investigate(courtCase: Case): Promise<CaseFile>;
  prosecute(caseFile: CaseFile): Promise<Argument>;
  defend(caseFile: CaseFile): Promise<Argument>;
  judge(
    caseFile: CaseFile,
    prosecution: Argument,
    defense: Argument,
    precedents: readonly Precedent[],
  ): Promise<Ruling>;
}

export function defaultModelFactory(env: NodeJS.ProcessEnv = process.env): ModelFactory {
  const config = loadModelConfig(env);
  return (role, modelName) => createModel(role, config, { maxTokens: 4096, modelName });
}

/** Where the path alone settles it; otherwise the investigator's answer stands. */
export function codeContextOfPath(path: string): CaseFile['codeContext'] | undefined {
  const parts = path.toLowerCase().split('/');
  const name = parts.at(-1) ?? '';
  if (path.startsWith('.github/')) return 'ci';
  if (
    parts.some((part) => part === 'test' || part === 'tests') ||
    name.startsWith('test_') ||
    name.endsWith('_test.py') ||
    name.includes('.test.')
  ) {
    return 'test';
  }
  if (parts.some((part) => part === 'examples' || part === 'docs')) return 'example';
  return undefined;
}

/** The case file the code can vouch for: real lines from disk, the rule and the Sonar issue. */
async function baseCaseFile(deps: CourtDeps, courtCase: Case): Promise<CaseFile> {
  const line = courtCase.line ?? 1;
  const flaggedCode = await deps.repo.readFile(courtCase.file, {
    startLine: Math.max(1, line - FLAGGED_CONTEXT_LINES),
    endLine: line + FLAGGED_CONTEXT_LINES,
  });
  let description: string;
  try {
    description = (await deps.ruleDescription?.(courtCase.rule)) ?? '';
  } catch {
    description = '';
  }
  if (description === '') description = `No description available for rule ${courtCase.rule}.`;
  const file: CaseFile = {
    caseId: courtCase.id,
    flaggedCode: location(flaggedCode),
    callers: [],
    dataSources: [],
    codeContext: codeContextOfPath(courtCase.file) ?? 'unknown',
    ruleDescription: description,
    evidence: [
      {
        id: 'E1',
        kind: 'code',
        summary: `Flagged code at ${courtCase.file}:${line}`,
        location: location(flaggedCode),
      },
      {
        id: `rule:${courtCase.rule}`,
        kind: 'rule',
        summary: `SonarQube rule ${courtCase.rule}`,
      },
      {
        id: 'sonar',
        kind: 'sonar_issue',
        summary: `${courtCase.severity}: ${courtCase.message || courtCase.rule}`,
      },
    ],
  };
  return isWorkflowPath(courtCase.file) ? withWorkflow(deps.repo, file, line) : file;
}

/** A workflow case is decided by who can run the job, so those facts are read for the court. */
async function withWorkflow(repo: RepoReader, base: CaseFile, line: number): Promise<CaseFile> {
  const facts = workflowContext(await repo.readText(base.flaggedCode.file), line);
  if (facts === undefined) return withNote(base, 'The workflow file could not be parsed');
  const evidence: EvidenceItem = { id: 'workflow', kind: 'code', summary: workflowSummary(facts) };
  return { ...base, workflow: facts, evidence: [...base.evidence, evidence] };
}

function location(slice: CodeLocation): CodeLocation {
  const { file, startLine, endLine, snippet } = slice;
  return { file, startLine, endLine, snippet };
}

/** Re-reads a location the model named; a file or line that does not exist yields nothing. */
async function verified(
  repo: RepoReader,
  file: string,
  startLine: number,
  endLine: number,
): Promise<CodeLocation | undefined> {
  try {
    return location(await repo.readFile(file, { startLine, endLine }));
  } catch {
    return undefined;
  }
}

/** Adds what the investigator found to the case file, keeping only locations that exist. */
async function merge(repo: RepoReader, base: CaseFile, found: Investigation): Promise<CaseFile> {
  const callers = [...base.callers];
  for (const c of found.callers) {
    const real = await verified(repo, c.file, c.startLine, c.endLine);
    if (real !== undefined) callers.push(real);
  }
  const evidence = [...base.evidence];
  let next = evidence.filter((item) => item.id.startsWith('E')).length + 1;
  for (const item of found.evidence) {
    let at: CodeLocation | undefined;
    if (item.file != null && item.startLine != null) {
      at = await verified(repo, item.file, item.startLine, item.endLine ?? item.startLine);
      // A claim about a place that does not exist is dropped with the place.
      if (at === undefined) continue;
    }
    const entry: EvidenceItem = { id: `E${next}`, kind: item.kind, summary: item.summary };
    if (at !== undefined) entry.location = at;
    evidence.push(entry);
    next += 1;
  }
  const file: CaseFile = {
    ...base,
    callers,
    dataSources: [...new Set([...base.dataSources, ...found.dataSources])],
    codeContext:
      codeContextOfPath(base.flaggedCode.file) ??
      (found.codeContext === 'unknown' ? base.codeContext : found.codeContext),
    evidence,
  };
  if (found.enclosingFunction) file.enclosingFunction = found.enclosingFunction;
  return CaseFileSchema.parse(file);
}

function withNote(base: CaseFile, summary: string): CaseFile {
  const id = `note${base.evidence.length}`;
  return { ...base, evidence: [...base.evidence, { id, kind: 'note', summary }] };
}

export function createCourtAgents(deps: CourtDeps): CourtAgents {
  const createRoleModel = deps.createModel ?? defaultModelFactory();
  const { log, repo } = deps;
  const tools = createRepoTools(repo);
  const availability = deps.availability ?? new ModelAvailability();
  const retries = { availability, sleep: deps.sleep };

  async function step<T>(
    agentName: 'investigator' | 'prosecutor' | 'defender' | 'judge',
    stepName: 'investigate' | 'argue' | 'judge',
    caseId: string,
    work: () => Promise<{ value: T; summary: string }>,
  ): Promise<T> {
    const base = { agent: agentName, caseId, step: stepName };
    await log({ ...base, type: 'step.started', summary: `${agentName} started` });
    const { value, summary } = await work();
    await log({ ...base, type: 'step.completed', summary });
    return value;
  }

  async function runInvestigator(
    courtCase: Case,
    base: CaseFile,
    request?: string,
  ): Promise<CaseFile> {
    const outcome = await callAgent({
      ...retries,
      role: 'investigator',
      instructions: INVESTIGATOR_INSTRUCTIONS,
      prompt: investigatorPrompt(
        courtCase,
        base.flaggedCode,
        base.ruleDescription,
        request,
        base.workflow,
      ),
      schema: InvestigationSchema,
      caseId: courtCase.id,
      step: 'investigate',
      createModel: createRoleModel,
      log,
      tools,
      maxTurns: INVESTIGATOR_MAX_TURNS,
    });
    if (outcome.kind === 'ok') return merge(repo, base, outcome.value);
    return withNote(base, 'UNSURE: the investigation produced no valid report; evidence is thin');
  }

  function investigate(courtCase: Case): Promise<CaseFile> {
    return step('investigator', 'investigate', courtCase.id, async () => {
      const file = await runInvestigator(courtCase, await baseCaseFile(deps, courtCase));
      return { value: file, summary: `case file with ${file.evidence.length} evidence items` };
    });
  }

  function argue(caseFile: CaseFile, side: Argument['side']): Promise<Argument> {
    const role = side === 'prosecution' ? 'prosecutor' : 'defender';
    const prosecuting = side === 'prosecution';
    return step(role, 'argue', caseFile.caseId, async () => {
      const outcome: AgentOutcome<{
        claims: string[];
        evidenceRefs: string[];
        attackPath?: string | null | undefined;
        concedes?: boolean;
        reason?: string | null | undefined;
      }> = await callAgent({
        ...retries,
        role,
        instructions: prosecuting ? PROSECUTOR_INSTRUCTIONS : DEFENDER_INSTRUCTIONS,
        prompt: advocatePrompt(caseFile),
        schema: prosecuting ? prosecutionSchema(caseFile) : defenseSchema(caseFile),
        caseId: caseFile.caseId,
        step: 'argue',
        createModel: createRoleModel,
        log,
      });
      if (outcome.kind !== 'ok') {
        const value: Argument = {
          caseId: caseFile.caseId,
          side,
          claims: [NO_ARGUMENT],
          evidenceRefs: [],
        };
        return { value, summary: NO_ARGUMENT };
      }
      const { claims, evidenceRefs, attackPath, concedes, reason } = outcome.value;
      if (concedes === true && reason) {
        const said = `Concedes: ${reason}`;
        const value: Argument = {
          caseId: caseFile.caseId,
          side,
          claims: [said],
          evidenceRefs,
          concedes,
          reason,
        };
        return { value, summary: `${side} concedes: ${reason}` };
      }
      const value: Argument = { caseId: caseFile.caseId, side, claims, evidenceRefs };
      if (attackPath) value.attackPath = attackPath;
      return { value, summary: `${side}: ${claims[0] ?? ''}` };
    });
  }

  /** Applies the court's own rules on top of a valid reply. */
  function restrain(ruling: Ruling, prosecution: Argument, defense: Argument): Ruling {
    let why: string | undefined;
    if ([prosecution, defense].some((a) => a.claims[0] === NO_ARGUMENT)) {
      why = 'one side produced no valid argument';
    } else if (ruling.verdict === 'EXPLOITABLE' && prosecution.concedes === true) {
      why = 'the prosecution conceded';
    } else if (ruling.verdict === 'EXPLOITABLE' && prosecution.attackPath === undefined) {
      why = 'the prosecution showed no attack path';
    } else if (ruling.confidence < MIN_CONFIDENCE) {
      why = `confidence is below ${MIN_CONFIDENCE}`;
    }
    if (why === undefined || ruling.verdict === 'UNSURE') return ruling;
    return {
      ...ruling,
      verdict: 'UNSURE',
      reasoning: `UNSURE because ${why}. The judge had said ${ruling.verdict}: ${ruling.reasoning}`,
    };
  }

  /** The case as the investigator needs it, rebuilt from the case file. */
  function caseOf(caseFile: CaseFile, ruleKey: string): Case {
    const flagged = caseFile.flaggedCode;
    return {
      id: caseFile.caseId,
      sonarIssueKey: caseFile.caseId,
      rule: ruleKey,
      severity: 'MEDIUM',
      file: flagged.file,
      line: Math.min(flagged.endLine, flagged.startLine + FLAGGED_CONTEXT_LINES),
      message: caseFile.evidence.find((e) => e.kind === 'sonar_issue')?.summary ?? '',
      tags: [],
      status: 'in_progress',
    };
  }

  function judge(
    caseFile: CaseFile,
    prosecution: Argument,
    defense: Argument,
    precedents: readonly Precedent[],
  ): Promise<Ruling> {
    const caseId = caseFile.caseId;
    const ruleKey = ruleKeyOf(caseFile);
    const usable = precedents.filter((p) => p.status !== 'overruled');

    return step('judge', 'judge', caseId, async () => {
      const ask = (file: CaseFile, mayRequestEvidence: boolean) =>
        callAgent({
          ...retries,
          role: 'judge',
          instructions: JUDGE_INSTRUCTIONS,
          prompt: judgePrompt(file, prosecution, defense, usable, mayRequestEvidence),
          schema: rulingReplySchema(ruleKey, usable),
          caseId,
          step: 'judge',
          createModel: createRoleModel,
          log,
          ...(mayRequestEvidence ? { handoffTo: 'investigator' } : {}),
        });

      let outcome = await ask(caseFile, true);
      if (outcome.kind === 'handoff') {
        // The only second look: the next judge call has no handoff tool.
        await log({
          agent: 'judge',
          caseId,
          step: 'judge',
          type: 'handoff',
          summary: `judge asked the investigator for more evidence: ${outcome.reason}`,
        });
        const more = await runInvestigator(
          caseOf(caseFile, ruleKey ?? 'unknown'),
          caseFile,
          outcome.reason,
        );
        await deps.onMoreEvidence?.(more);
        outcome = await ask(more, false);
      }

      const ruling: Ruling =
        outcome.kind === 'ok'
          ? restrain(RulingSchema.parse({ caseId, ...outcome.value }), prosecution, defense)
          : {
              caseId,
              verdict: 'UNSURE',
              pattern: 'other',
              confidence: 0,
              reasoning: 'UNSURE: the judge gave no valid ruling.',
              citedPrecedents: [],
            };
      await log({
        agent: 'judge',
        caseId,
        step: 'judge',
        type: 'ruling',
        summary: `${ruling.verdict} (${ruling.confidence}): ${ruling.pattern}`,
        data: { ...ruling },
      });
      return { value: ruling, summary: `ruled ${ruling.verdict}` };
    });
  }

  return {
    investigate,
    prosecute: (caseFile) => argue(caseFile, 'prosecution'),
    defend: (caseFile) => argue(caseFile, 'defense'),
    judge,
  };
}
