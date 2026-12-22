import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isQuarantinedMemoryRecord } from '@future-agi/omega-memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Case } from '../contracts/case.js';
import type { Ruling } from '../contracts/ruling.js';
import {
  DEFAULT_PRECEDENT_STORE,
  PrecedentMemory,
  PrecedentNotFoundError,
  PrecedentStateError,
} from './memory.js';
import { stripSecrets } from './secrets.js';

let dir: string;
let memory: PrecedentMemory;
const open = (orgId?: string): PrecedentMemory =>
  new PrecedentMemory({
    storePath: join(dir, 'p', 'precedents.json'),
    ...(orgId ? { orgId } : {}),
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nc-precedents-'));
  memory = open();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const subject = (over: Partial<Case> = {}): Case => ({
  id: 'AZ-1',
  sonarIssueKey: 'K-1',
  rule: 'typescript:S4790',
  severity: 'MEDIUM',
  file: 'src/cache.ts',
  line: 12,
  message: 'Make sure this weak hash is safe',
  tags: [],
  status: 'open',
  ...over,
});
const ruling = (over: Partial<Ruling> = {}): Ruling => ({
  caseId: 'AZ-1',
  verdict: 'SAFE',
  pattern: 'md5-cache-key',
  confidence: 0.9,
  reasoning: 'md5 only builds a cache key, nothing secret is hashed',
  citedPrecedents: [],
  ...over,
});
const search = (m: PrecedentMemory, text: string, includeQuarantined = false) =>
  m.store.search({
    text,
    scopes: ['org'],
    orgId: m.orgId,
    includeQuarantined,
  });

describe('record', () => {
  it('creates pending precedents with readable, increasing ids', async () => {
    const a = await memory.record(ruling(), subject());
    const b = await memory.record(
      ruling({ caseId: 'AZ-2', pattern: 'http-localhost' }),
      subject({ id: 'AZ-2' }),
    );
    expect(a).toMatchObject({ id: 'P-1', status: 'pending', ruleKey: 'typescript:S4790' });
    expect(a.summary).toContain('src/cache.ts:12');
    expect(b.id).toBe('P-2');
  });

  it('is idempotent for the same case and ruling, also across a restart', async () => {
    const first = await memory.record(ruling(), subject());
    const again = await open().record(ruling(), subject());
    expect(again).toEqual(first);
    expect(await memory.list()).toHaveLength(1);
    const other = await memory.record(ruling({ verdict: 'EXPLOITABLE' }), subject());
    expect(other.id).toBe('P-2');
  });

  it('keeps ids stable across restarts and does not reuse them', async () => {
    await memory.record(ruling(), subject());
    const next = await open().record(ruling({ caseId: 'AZ-9' }), subject({ id: 'AZ-9' }));
    expect(next.id).toBe('P-2');
  });

  it('omits the line when the case has none', async () => {
    const p = await memory.record(ruling(), subject({ line: undefined }));
    expect(p.summary).toContain('in src/cache.ts:');
  });

  it('strips secrets from the stored text', async () => {
    const token = ['gh', 'p_'].join('') + 'Zz09'.repeat(9);
    const value = ['hunt', 'er2!'].join('');
    const assignment = ['pass', 'word=', value].join('');
    const p = await memory.record(
      ruling({ reasoning: `the file passes ${token} and ${assignment} to the API` }),
      subject(),
    );
    const raw = JSON.stringify(
      await memory.store.list('org', { identity: { orgId: memory.orgId } }),
    );
    for (const secret of [token, value]) {
      expect(p.summary).not.toContain(secret);
      expect(raw).not.toContain(secret);
    }
  });

  it('falls back to a text-free record when Omega blocks the write', async () => {
    // Make Omega's guard refuse the first write, as if the stripper had missed a secret.
    const sneaky = ['gh', 'p_'].join('') + 'Zz09'.repeat(9);
    const real = memory.store.put.bind(memory.store);
    let calls = 0;
    memory.store.put = (async (...args: Parameters<typeof real>) => {
      calls += 1;
      if (calls === 1) await real({ ...args[0], content: `x ${sneaky}` });
      return real(...args);
    }) as typeof real;
    const p = await memory.record(ruling(), subject());
    expect(p.summary).toContain('text withheld');
    expect(calls).toBe(2);
  });

  it('reports a persistent write block and rethrows other errors', async () => {
    const sneaky = ['gh', 'p_'].join('') + 'Zz09'.repeat(9);
    const real = memory.store.put.bind(memory.store);
    memory.store.put = ((...args: Parameters<typeof real>) =>
      real({ ...args[0], content: `x ${sneaky}` })) as typeof real;
    await expect(memory.record(ruling(), subject())).rejects.toMatchObject({
      name: 'PrecedentWriteBlockedError',
    });
    memory.store.put = (() => Promise.reject(new Error('disk full'))) as typeof real;
    await expect(memory.record(ruling({ caseId: 'AZ-3' }), subject())).rejects.toThrow('disk full');
  });
});

describe('quarantine and ratify', () => {
  it('hides pending from default Omega recall but not from findSimilar', async () => {
    const p = await memory.record(ruling(), subject());
    expect(await search(memory, 'md5 cache key')).toHaveLength(0);
    const optIn = await search(memory, 'md5 cache key', true);
    expect(optIn).toHaveLength(1);
    const record = optIn[0]?.record;
    expect(record && isQuarantinedMemoryRecord(record)).toBe(true);
    expect(record?.importance).toBeLessThanOrEqual(0.2);

    const similar = await memory.findSimilar({
      rule: 'typescript:S4790',
      pattern: 'md5-cache-key',
    });
    expect(similar).toEqual([p]);
    expect(similar[0]?.status).toBe('pending');
  });

  it('ratify releases the record into default recall', async () => {
    await memory.record(ruling(), subject());
    const done = await memory.ratify('P-1');
    expect(done.status).toBe('ratified');
    const hits = await search(memory, 'md5 cache key');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.record.importance).toBeGreaterThan(0.2);
    expect(hits.filter((h) => isQuarantinedMemoryRecord(h.record))).toEqual([]);
    expect((await memory.ratify('P-1')).status).toBe('ratified');
    expect((await memory.findSimilar({ rule: 'typescript:S4790' }))[0]?.status).toBe('ratified');
  });

  it('rejects unknown and overruled precedents', async () => {
    await expect(memory.ratify('P-9')).rejects.toBeInstanceOf(PrecedentNotFoundError);
    await memory.record(ruling(), subject());
    await memory.record(ruling({ caseId: 'AZ-2' }), subject({ id: 'AZ-2' }));
    await memory.overrule('P-1', 'P-2');
    await expect(memory.ratify('P-1')).rejects.toBeInstanceOf(PrecedentStateError);
  });
});

describe('overrule', () => {
  it('marks old overruled, links new to old with contradicts, sets overrules', async () => {
    await memory.record(ruling(), subject());
    await memory.record(
      ruling({ caseId: 'AZ-2', verdict: 'EXPLOITABLE' }),
      subject({ id: 'AZ-2' }),
    );
    const next = await memory.overrule('P-1', 'P-2');
    expect(next).toMatchObject({ id: 'P-2', overrules: 'P-1' });
    const all = await memory.list();
    expect(all[0]?.status).toBe('overruled');
    const links = await memory.store.listLinks();
    expect(links).toHaveLength(1);
    expect(links[0]?.kind).toBe('contradicts');

    await memory.overrule('P-1', 'P-2');
    expect(await memory.store.listLinks()).toHaveLength(1);
    const found = await memory.findSimilar({ rule: 'typescript:S4790' });
    expect(found.map((f) => f.id)).toEqual(['P-2']);
  });

  it('keeps overruled precedents out of default recall', async () => {
    await memory.record(ruling(), subject());
    await memory.record(ruling({ caseId: 'AZ-2' }), subject({ id: 'AZ-2' }));
    await memory.ratify('P-1');
    await memory.ratify('P-2');
    await memory.overrule('P-1', 'P-2');
    // Only the ratified winner remains in Omega's default recall.
    expect(await search(memory, 'md5 cache key')).toHaveLength(1);
  });

  it('refuses an overruled winner and a second target', async () => {
    for (const caseId of ['a', 'b', 'c']) await memory.record(ruling({ caseId }), subject());
    await memory.overrule('P-1', 'P-2');
    await expect(memory.overrule('P-3', 'P-1')).rejects.toBeInstanceOf(PrecedentStateError);
    await expect(memory.overrule('P-3', 'P-2')).rejects.toBeInstanceOf(PrecedentStateError);
  });

  it('refuses self-overrule and unknown ids', async () => {
    await memory.record(ruling(), subject());
    await expect(memory.overrule('P-1', 'P-1')).rejects.toBeInstanceOf(PrecedentStateError);
    await expect(memory.overrule('P-1', 'P-7')).rejects.toBeInstanceOf(PrecedentNotFoundError);
  });
});

describe('review regressions', () => {
  it('redacts Sonar tokens and webhook URLs', () => {
    const sonar = ['squ', '0123456789abcdef0123456789abcdef01234567'].join('_');
    const slack = ['https://hooks.slack.com', 'services', 'T000', 'B000', 'xyz'].join('/');
    const discord = ['https://discord.com/api', 'webhooks', '123', 'abc'].join('/');
    const out = stripSecrets(`see ${sonar} and ${slack} and ${discord}`);
    expect(out).not.toContain(sonar);
    expect(out).not.toContain('T000');
    expect(out).not.toContain('webhooks/123');
  });

  it('keeps one precedent when a re-run judge rewords its reasoning', async () => {
    const memory = open();
    const first = await memory.record(ruling(), subject());
    const again = await memory.record(ruling({ reasoning: 'Worded another way.' }), subject());
    expect(again.id).toBe(first.id);
    expect(await memory.list()).toHaveLength(1);
  });

  it('refuses to let a pending precedent overrule a ratified one', async () => {
    const memory = open();
    await memory.record(ruling(), subject());
    await memory.record(ruling({ caseId: 'case-2' }), subject());
    await memory.ratify('P-1');
    await expect(memory.overrule('P-1', 'P-2')).rejects.toBeInstanceOf(PrecedentStateError);
  });
});

describe('findSimilar', () => {
  it('ranks rule + pattern over rule only, ratified before pending on ties, limit 3', async () => {
    await memory.record(ruling({ caseId: 'a', pattern: 'weak-hash-security' }), subject());
    await memory.record(ruling({ caseId: 'b' }), subject());
    await memory.record(ruling({ caseId: 'c', reasoning: 'cache key only' }), subject());
    await memory.record(ruling({ caseId: 'd', reasoning: 'another cache key' }), subject());
    await memory.ratify('P-3');
    const out = await memory.findSimilar({ rule: 'typescript:S4790', pattern: 'md5-cache-key' });
    expect(out).toHaveLength(3);
    expect(out.map((o) => o.id)).not.toContain('P-1');
    expect(out[0]?.status).toBe('ratified');
    expect(await memory.findSimilar({ rule: 'typescript:S4790' }, 4)).toHaveLength(4);
  });

  it('accepts a Case as the query', async () => {
    await memory.record(ruling(), subject());
    expect(await memory.findSimilar(subject({ id: 'AZ-5' }))).toHaveLength(1);
  });

  it('falls back to keywords over the summary when rule and pattern differ', async () => {
    await memory.record(ruling(), subject());
    const out = await memory.findSimilar({
      rule: 'other:S1',
      message: 'hash used to build a cache key',
    });
    expect(out.map((o) => o.id)).toEqual(['P-1']);
    expect(await memory.findSimilar({ rule: 'other:S1', message: 'zzz qqq' })).toEqual([]);
    expect(await memory.findSimilar({ rule: '' })).toEqual([]);
  });
});

describe('tenancy', () => {
  it('does not show one org the precedents of another', async () => {
    await memory.record(ruling(), subject());
    const other = open('someone-else');
    expect(await other.list()).toEqual([]);
    expect(await other.findSimilar({ rule: 'typescript:S4790' })).toEqual([]);
  });

  it('defaults to the night-court org and a store under .omega', () => {
    expect(memory.orgId).toBe('night-court');
    expect(DEFAULT_PRECEDENT_STORE.startsWith('.omega')).toBe(true);
  });
});
