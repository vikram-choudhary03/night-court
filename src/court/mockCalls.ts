/**
 * Every call the court makes to the outside world in a mock run, written before the call takes
 * effect. The court log drops repeated events, so only this shows work that was done twice.
 */
import { z } from 'zod';
import { appendLog, readLog } from './mockLog.js';
import type { CourtPorts } from './types.js';

const CallSchema = z.object({
  op: z.enum([
    'docket',
    'ruledCaseIds',
    'findSimilar',
    'record',
    'investigate',
    'prosecute',
    'defend',
    'judge',
    'fix',
    'prState',
    'prGateStatus',
    'listPrIssues',
    'mergeSquash',
  ]),
  /** Absent for calls about the whole run. */
  caseId: z.string().optional(),
  attempt: z.number().int().positive().optional(),
});
export type MockCall = z.infer<typeof CallSchema>;

export const readCallLog = (path: string): Promise<MockCall[]> => readLog(path, CallSchema);

export interface CaseLookup {
  readonly ofRule: (rule: string) => string | undefined;
  readonly ofPr: (pr: number) => Promise<string | undefined>;
}

/** The same ports, noting each call in the log at `path`. */
export function recordCalls(ports: CourtPorts, path: string, lookup: CaseLookup): CourtPorts {
  const note = (call: MockCall): Promise<void> => appendLog(path, call);
  const notePr = async (op: MockCall['op'], pr: number): Promise<void> =>
    note({ op, caseId: await lookup.ofPr(pr) });
  const { precedents, verifier } = ports;
  return {
    docket: async (options) => {
      await note({ op: 'docket' });
      return ports.docket(options);
    },
    createAgents: (log, onMoreEvidence, availability) => {
      const agents = ports.createAgents(log, onMoreEvidence, availability);
      return {
        investigate: async (courtCase) => {
          await note({ op: 'investigate', caseId: courtCase.id });
          return agents.investigate(courtCase);
        },
        prosecute: async (file) => {
          await note({ op: 'prosecute', caseId: file.caseId });
          return agents.prosecute(file);
        },
        defend: async (file) => {
          await note({ op: 'defend', caseId: file.caseId });
          return agents.defend(file);
        },
        judge: async (file, ...rest) => {
          await note({ op: 'judge', caseId: file.caseId });
          return agents.judge(file, ...rest);
        },
      };
    },
    precedents: {
      ruledCaseIds: async () => {
        await note({ op: 'ruledCaseIds' });
        return precedents.ruledCaseIds();
      },
      findSimilar: async (query) => {
        await note({ op: 'findSimilar', caseId: lookup.ofRule(query.rule) });
        return precedents.findSimilar(query);
      },
      record: async (ruling, subject) => {
        await note({ op: 'record', caseId: subject.id });
        return precedents.record(ruling, subject);
      },
    },
    fix: async (input, context) => {
      await note({ op: 'fix', caseId: input.case.id, attempt: input.attempt });
      return ports.fix(input, context);
    },
    verifier: {
      ...verifier,
      sonar: {
        prGateStatus: async (key, pr) => {
          await notePr('prGateStatus', pr);
          return verifier.sonar.prGateStatus(key, pr);
        },
        listPrIssues: async (key, pr) => {
          await notePr('listPrIssues', pr);
          return verifier.sonar.listPrIssues(key, pr);
        },
      },
      gh: {
        prState: async (pr) => {
          await notePr('prState', pr);
          return verifier.gh.prState(pr);
        },
        mergeSquash: async (pr) => {
          await notePr('mergeSquash', pr);
          return verifier.gh.mergeSquash(pr);
        },
      },
    },
  };
}
