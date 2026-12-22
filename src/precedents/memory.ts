import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  FileMemoryStore,
  MEMORY_QUARANTINE_METADATA_KEY,
  MEMORY_QUARANTINE_TAG,
  MemoryWriteBlockedError,
  clampQuarantinedImportance,
  memoryQuarantineVerdict,
  type MemoryRecord,
} from '@future-agi/omega-memory';
import { z } from 'zod';
import type { Case } from '../contracts/case.js';
import {
  PrecedentPatternSchema,
  PrecedentSchema,
  type Precedent,
  type PrecedentPattern,
  type Ruling,
} from '../contracts/ruling.js';
import { stripSecrets } from './secrets.js';

export const DEFAULT_PRECEDENT_STORE = join('.omega', 'precedents', 'precedents.json');
export const DEFAULT_ORG_ID = 'night-court';
export const DEFAULT_RECALL_LIMIT = 3;
const RATIFIED_IMPORTANCE = 0.8;
const PRECEDENT_TAG = 'precedent';
const ID_PREFIX = 'P-';
const MAX_SUMMARY = 600;
/** Words too common in Sonar messages and rulings to signal similarity. */
const STOPWORDS = new Set(
  'and are but for from has have its make not nothing only safe sure that the this use used using was with'.split(
    ' ',
  ),
);

/** What Omega holds under `metadata.precedent`: the Precedent plus idempotency bookkeeping. */
const StoredPrecedentSchema = PrecedentSchema.extend({
  caseId: z.string().min(1),
  recordKey: z.string().min(1),
});
type StoredPrecedent = z.infer<typeof StoredPrecedentSchema>;
const MetadataSchema = z.object({ precedent: StoredPrecedentSchema });

export interface PrecedentMemoryOptions {
  /** Store file; the keyfile is created beside it. Defaults to .omega/precedents/precedents.json. */
  storePath?: string;
  /** Tenant id passed on every Omega read, list, update and delete. */
  orgId?: string;
}

/** What findSimilar matches on. `pattern` is the Judge's label when it is known. */
export interface SimilarQuery {
  rule: string;
  pattern?: PrecedentPattern | undefined;
  message?: string | undefined;
}

export class PrecedentNotFoundError extends Error {
  constructor(id: string) {
    super(`precedent ${id} not found`);
    this.name = 'PrecedentNotFoundError';
  }
}

export class PrecedentStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrecedentStateError';
  }
}

export class PrecedentWriteBlockedError extends Error {
  constructor(readonly blockedBy: readonly string[]) {
    super(`Omega refused the precedent write (${blockedBy.join(', ')})`);
    this.name = 'PrecedentWriteBlockedError';
  }
}

type Metadata = NonNullable<MemoryRecord['metadata']>;

interface Loaded {
  record: MemoryRecord;
  stored: StoredPrecedent;
}

function toPrecedent(stored: StoredPrecedent): Precedent {
  return PrecedentSchema.parse({
    id: stored.id,
    ruleKey: stored.ruleKey,
    pattern: stored.pattern,
    summary: stored.summary,
    verdict: stored.verdict,
    status: stored.status,
    ...(stored.overrules === undefined ? {} : { overrules: stored.overrules }),
  });
}

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 3 && !STOPWORDS.has(word)) out.add(word);
  }
  return out;
}

function idNumber(id: string): number {
  const n = Number(id.slice(ID_PREFIX.length));
  return Number.isInteger(n) ? n : 0;
}

function recordKeyOf(ruling: Ruling): string {
  // Reasoning is left out: a judge step re-run after a crash words it differently.
  const material = JSON.stringify([ruling.caseId, ruling.verdict, ruling.pattern]);
  return createHash('sha256').update(material).digest('hex').slice(0, 24);
}

/** Precedent memory on an Omega multi-tenant FileMemoryStore. */
export class PrecedentMemory {
  /** The underlying Omega store (exposed so tests can prove quarantine against default recall). */
  readonly store: FileMemoryStore;
  readonly orgId: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: PrecedentMemoryOptions = {}) {
    const storePath = options.storePath ?? DEFAULT_PRECEDENT_STORE;
    mkdirSync(dirname(storePath), { recursive: true });
    this.orgId = options.orgId ?? DEFAULT_ORG_ID;
    this.store = new FileMemoryStore(storePath, { tenancy: 'multi-tenant' });
  }

  /** Runs operations one at a time so id allocation and idempotency checks cannot interleave. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Loaded[]> {
    const records = await this.store.list('org', { identity: { orgId: this.orgId } });
    const out: Loaded[] = [];
    for (const record of records) {
      const parsed = MetadataSchema.safeParse(record.metadata);
      if (parsed.success) out.push({ record, stored: parsed.data.precedent });
    }
    return out;
  }

  private static find(all: readonly Loaded[], id: string): Loaded {
    const found = all.find((l) => l.stored.id === id);
    if (found === undefined) throw new PrecedentNotFoundError(id);
    return found;
  }

  private static tagsFor(stored: StoredPrecedent): string[] {
    const tags = [PRECEDENT_TAG, `rule:${stored.ruleKey}`, `pattern:${stored.pattern}`];
    if (stored.status !== 'ratified') tags.push(MEMORY_QUARANTINE_TAG);
    return tags;
  }

  private static metadataFor(stored: StoredPrecedent): Metadata {
    const meta: Metadata = { precedent: { ...stored } };
    if (stored.status === 'ratified') return meta;
    // Nested under the reserved key: the documented top-level merge is silently ignored (FEEDBACK O1).
    return {
      ...meta,
      [MEMORY_QUARANTINE_METADATA_KEY]: memoryQuarantineVerdict({
        reason: stored.status === 'pending' ? 'needs_review' : 'overruled',
        status: stored.status,
      }),
    };
  }

  private async write(stored: StoredPrecedent, confidence: number): Promise<StoredPrecedent> {
    const base = {
      scope: 'org' as const,
      orgId: this.orgId,
      kind: 'semantic' as const,
      tags: PrecedentMemory.tagsFor(stored),
      importance: clampQuarantinedImportance(confidence),
      metadata: PrecedentMemory.metadataFor(stored),
    };
    const content = `${stored.ruleKey} ${stored.pattern} ${stored.verdict} ${stored.summary}`;
    try {
      await this.store.put({ ...base, content });
      return stored;
    } catch (error) {
      if (!(error instanceof MemoryWriteBlockedError)) throw error;
      // Retry once with the free text dropped; the rule, pattern and verdict are enough to recall.
      const bare = { ...stored, summary: `${stored.ruleKey} ${stored.pattern} (text withheld)` };
      try {
        await this.store.put({
          ...base,
          content: `${bare.ruleKey} ${bare.pattern} ${bare.verdict}`,
          metadata: PrecedentMemory.metadataFor(bare),
        });
        return bare;
      } catch (second) {
        if (second instanceof MemoryWriteBlockedError) {
          throw new PrecedentWriteBlockedError(second.blockedBy);
        }
        throw second;
      }
    }
  }

  private async rewrite(loaded: Loaded, next: StoredPrecedent): Promise<Precedent> {
    const ratified = next.status === 'ratified';
    // Omega has no per-record release (its promotion queue writes a new record instead), so ratify
    // rewrites the record without the quarantine key (FEEDBACK O9).
    const updated = await this.store.update(
      loaded.record.id,
      {
        tags: PrecedentMemory.tagsFor(next),
        metadata: PrecedentMemory.metadataFor(next),
        importance: ratified
          ? RATIFIED_IMPORTANCE
          : clampQuarantinedImportance(loaded.record.importance),
      },
      { identity: { orgId: this.orgId } },
    );
    if (updated === undefined) throw new PrecedentNotFoundError(next.id);
    return toPrecedent(next);
  }

  /** Stores a ruling as a pending precedent. Re-running with the same case and ruling returns the first. */
  record(ruling: Ruling, subject: Case): Promise<Precedent> {
    return this.serial(async () => {
      const recordKey = recordKeyOf(ruling);
      const all = await this.load();
      const existing = all.find((l) => l.stored.recordKey === recordKey);
      if (existing !== undefined) return toPrecedent(existing.stored);
      const next = Math.max(0, ...all.map((l) => idNumber(l.stored.id))) + 1;
      const where = subject.line === undefined ? subject.file : `${subject.file}:${subject.line}`;
      const summary = stripSecrets(
        `${subject.rule} ${ruling.pattern} in ${where}: ${subject.message}. ${ruling.reasoning}`,
      ).slice(0, MAX_SUMMARY);
      const stored: StoredPrecedent = {
        id: `${ID_PREFIX}${next}`,
        ruleKey: subject.rule,
        pattern: PrecedentPatternSchema.parse(ruling.pattern),
        summary,
        verdict: ruling.verdict,
        status: 'pending',
        caseId: ruling.caseId,
        recordKey,
      };
      return toPrecedent(await this.write(stored, ruling.confidence));
    });
  }

  /** Releases a pending precedent from quarantine. Only the approval flow may call this. */
  ratify(precedentId: string): Promise<Precedent> {
    return this.serial(async () => {
      const loaded = PrecedentMemory.find(await this.load(), precedentId);
      const { status } = loaded.stored;
      if (status === 'ratified') return toPrecedent(loaded.stored);
      if (status === 'overruled') {
        throw new PrecedentStateError(`${precedentId} is overruled and cannot be ratified`);
      }
      return this.rewrite(loaded, { ...loaded.stored, status: 'ratified' });
    });
  }

  /** Marks `oldId` overruled by `newId`: a `contradicts` link new -> old and new.overrules = old. */
  overrule(oldId: string, newId: string): Promise<Precedent> {
    return this.serial(async () => {
      if (oldId === newId) throw new PrecedentStateError('a precedent cannot overrule itself');
      const all = await this.load();
      const oldOne = PrecedentMemory.find(all, oldId);
      const newOne = PrecedentMemory.find(all, newId);
      if (newOne.stored.status === 'overruled') {
        throw new PrecedentStateError(`${newId} is overruled and cannot overrule ${oldId}`);
      }
      if (oldOne.stored.status === 'ratified' && newOne.stored.status !== 'ratified') {
        throw new PrecedentStateError(`${newId} is not ratified and cannot overrule ${oldId}`);
      }
      const { overrules } = newOne.stored;
      if (overrules !== undefined && overrules !== oldId) {
        throw new PrecedentStateError(`${newId} already overrules ${overrules}`);
      }
      const links = await this.store.listLinks();
      const linked = links.some(
        (l) =>
          l.kind === 'contradicts' &&
          l.sourceId === newOne.record.id &&
          l.targetId === oldOne.record.id,
      );
      if (!linked) {
        await this.store.createLink({
          sourceId: newOne.record.id,
          targetId: oldOne.record.id,
          kind: 'contradicts',
          label: `${newId} overrules ${oldId}`,
        });
      }
      await this.rewrite(oldOne, { ...oldOne.stored, status: 'overruled' });
      return this.rewrite(newOne, { ...newOne.stored, overrules: oldId });
    });
  }

  /** Ids of the cases that already have a recorded ruling (any status). */
  async ruledCaseIds(): Promise<Set<string>> {
    return new Set((await this.load()).map((l) => l.stored.caseId));
  }

  /** The precedents recorded from one case's rulings, oldest id first. */
  async findByCase(caseId: string): Promise<Precedent[]> {
    const own = (await this.load()).filter((l) => l.stored.caseId === caseId);
    return own.map((l) => toPrecedent(l.stored)).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  }

  /** Every precedent of this tenant, oldest id first. */
  async list(): Promise<Precedent[]> {
    const all = await this.load();
    return all.map((l) => toPrecedent(l.stored)).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  }

  /**
   * Top ratified + pending precedents (pending are marked by `status`). Ranked by rule match, then
   * pattern match, with a keyword overlap over the summary as the fallback. Overruled ones are skipped.
   */
  async findSimilar(
    query: SimilarQuery,
    limit: number = DEFAULT_RECALL_LIMIT,
  ): Promise<Precedent[]> {
    const wanted = tokens(query.message ?? '');
    const scored: { stored: StoredPrecedent; score: number }[] = [];
    for (const { stored } of await this.load()) {
      if (stored.status === 'overruled') continue;
      const own = tokens(stored.summary);
      let overlap = 0;
      for (const word of wanted) if (own.has(word)) overlap += 1;
      const keyword = wanted.size === 0 ? 0 : overlap / wanted.size;
      const score =
        (stored.ruleKey === query.rule ? 4 : 0) +
        (query.pattern !== undefined && stored.pattern === query.pattern ? 2 : 0) +
        keyword;
      if (score > 0) scored.push({ stored, score });
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.stored.status === 'ratified') - Number(a.stored.status === 'ratified') ||
        idNumber(a.stored.id) - idNumber(b.stored.id),
    );
    return scored.slice(0, limit).map((s) => toPrecedent(s.stored));
  }
}
