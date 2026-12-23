/** What each agent's model must reply with, before the court turns it into a contract type. */
import { z } from 'zod';
import {
  PrecedentPatternSchema,
  VerdictSchema,
  type CaseFile,
  type Precedent,
} from '../contracts/index.js';

const line = z.number().int().positive();
const text = z.string().trim().min(1).max(4000);
const optionalText = z.string().max(500).nullish();

export const InvestigationSchema = z.object({
  enclosingFunction: optionalText,
  callers: z.array(z.object({ file: z.string().min(1), startLine: line, endLine: line })).max(20),
  dataSources: z.array(text).max(20),
  codeContext: z.enum(['production', 'test', 'example', 'ci', 'unknown']),
  evidence: z
    .array(
      z.object({
        kind: z.enum(['code', 'caller', 'data_source', 'git_blame', 'note']),
        summary: text,
        file: z.string().nullish(),
        startLine: line.nullish(),
        endLine: line.nullish(),
      }),
    )
    .max(30),
});
export type Investigation = z.infer<typeof InvestigationSchema>;

const claims = z.array(text).min(1).max(12);

/** An argument may cite only evidence that is in the case file. */
function evidenceRefs(caseFile: CaseFile) {
  const known = new Set(caseFile.evidence.map((item) => item.id));
  return z.array(
    z.string().refine((id) => known.has(id), { message: 'not an evidence id of this case file' }),
  );
}

export function prosecutionSchema(caseFile: CaseFile) {
  return z
    .object({
      claims: z.array(text).max(12),
      evidenceRefs: evidenceRefs(caseFile),
      attackPath: text.nullish(),
      concedes: z.boolean().default(false),
      reason: text.nullish(),
    })
    .superRefine((reply, ctx) => {
      const require = (ok: boolean, path: string, message: string): void => {
        if (!ok) ctx.addIssue({ code: 'custom', path: [path], message });
      };
      if (reply.concedes) {
        require(Boolean(reply.reason), 'reason', 'a concession needs a reason');
        require(!reply.attackPath, 'attackPath', 'must be null when you concede');
        return;
      }
      const otherwise = 'or set concedes to true with a reason';
      require(Boolean(reply.attackPath), 'attackPath', `name the attack path, ${otherwise}`);
      require(reply.claims.length > 0, 'claims', `argue EXPLOITABLE, ${otherwise}`);
      require(reply.evidenceRefs.length > 0, 'evidenceRefs', `cite evidence, ${otherwise}`);
    });
}

export function defenseSchema(caseFile: CaseFile) {
  return z.object({ claims, evidenceRefs: evidenceRefs(caseFile) });
}

/** The rule key travels in the case file as the id of its `rule` evidence: `rule:<key>`. */
export function ruleKeyOf(caseFile: CaseFile): string | undefined {
  const item = caseFile.evidence.find((e) => e.kind === 'rule' && e.id.startsWith('rule:'));
  return item?.id.slice('rule:'.length);
}

/**
 * The ruling reply. Citations must be among the precedents passed in, and every precedent matching this
 * rule and the assigned pattern must be cited.
 */
export function rulingReplySchema(ruleKey: string | undefined, precedents: readonly Precedent[]) {
  const known = new Set(precedents.map((p) => p.id));
  return z
    .object({
      verdict: VerdictSchema,
      pattern: PrecedentPatternSchema,
      confidence: z.number().min(0).max(1),
      reasoning: text,
      citedPrecedents: z.array(z.string()),
    })
    .superRefine((reply, ctx) => {
      const cited = new Set(reply.citedPrecedents);
      const unknown = reply.citedPrecedents.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['citedPrecedents'],
          message: `not among the precedents passed in: ${unknown.join(', ')}`,
        });
      }
      const missing = precedents
        .filter((p) => p.ruleKey === ruleKey && p.pattern === reply.pattern && !cited.has(p.id))
        .map((p) => p.id);
      if (missing.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['citedPrecedents'],
          message: `matching precedents must be cited: ${missing.join(', ')}`,
        });
      }
    });
}
