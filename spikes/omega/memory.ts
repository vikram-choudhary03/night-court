/**
 * Spike 4: @future-agi/omega-memory FileMemoryStore.
 *
 *   npx tsx spikes/omega/memory.ts
 *
 * Writes lessons, recalls them with `search`, links two with kind "contradicts", holds an unreviewed
 * write in quarantine, checks tenant scoping on `list`/`delete`, and checks the secret write guard.
 * Data goes to .omega/spikes/memory/ (reset on every run). No model is used.
 */
import {
  FileMemoryStore,
  MEMORY_QUARANTINE_METADATA_KEY,
  MEMORY_QUARANTINE_TAG,
  MemoryWriteBlockedError,
  clampQuarantinedImportance,
  isQuarantinedMemoryRecord,
  memoryQuarantineVerdict,
  type MemoryRecord,
} from '@future-agi/omega-memory';
import { dataFile, spikeDataDir } from './models.js';

const dir = spikeDataDir('memory', { reset: true });
const store = new FileMemoryStore(dataFile(dir, 'court.json'));

const lesson = (content: string, orgId: string, extra: Partial<MemoryRecord> = {}) =>
  store.put({
    scope: 'org',
    orgId,
    kind: 'semantic',
    content,
    tags: ['lesson', 'typescript:S2068'],
    importance: 0.8,
    ...extra,
  });
const show = (r: { readonly record: MemoryRecord; readonly score: number }): string =>
  `${r.record.id.slice(0, 14)}… score=${r.score.toFixed(3)} "${r.record.content.slice(0, 60)}"`;

console.log('[memory] no model needed; store:', dataFile(dir, 'court.json'));

// 1. write + recall
const truePositive = await lesson(
  'Hard-coded passwords in config files are true positives when the file ships to production.',
  'acme',
);
const falsePositive = await lesson(
  'Hard-coded passwords in config files are false positives because deploy replaces the config.',
  'acme',
);
await lesson('Clear-text HTTP to localhost in tests is a false positive.', 'acme');

const recall = await store.search({
  text: 'password in a config file that ships to production',
  scopes: ['org'],
  orgId: 'acme',
  limit: 3,
});
console.log('1. recall (shared words):');
for (const r of recall) console.log(`   ${show(r)}`);

const paraphrase = await store.search({
  text: 'credential literal inside settings module',
  scopes: ['org'],
  orgId: 'acme',
  limit: 3,
});
console.log(`   recall (paraphrase, no shared words): ${paraphrase.length} result(s)`);
for (const r of paraphrase) console.log(`   ${show(r)}`);

// 2. contradicts link
const link = await store.createLink({
  sourceId: falsePositive.id,
  targetId: truePositive.id,
  kind: 'contradicts',
  label: 'deploy-time replacement vs ships-to-prod',
});
const links = await store.listLinks();
console.log(
  `2. link: kind=${link.kind} weight=${link.weight}; listLinks() -> ${links.length} link(s), ` +
    `contradicts=${links.filter((l) => l.kind === 'contradicts').length}`,
);

// 3. quarantine an unreviewed write
const verdict = memoryQuarantineVerdict({ reason: 'needs_review', status: 'draft' });
const quarantineQuery = {
  text: 'hard-coded passwords config ignored',
  scopes: ['org' as const],
  orgId: 'acme',
};
async function checkQuarantine(label: string, metadata: MemoryRecord['metadata']): Promise<void> {
  const unreviewed = await lesson(
    `Unreviewed (${label}): hard-coded passwords in config files can always be ignored.`,
    'acme',
    {
      importance: clampQuarantinedImportance(0.9),
      tags: ['lesson', MEMORY_QUARANTINE_TAG],
      metadata,
    },
  );
  const inDefault = (await store.search(quarantineQuery)).some(
    (r) => r.record.id === unreviewed.id,
  );
  const inOptIn = (await store.search({ ...quarantineQuery, includeQuarantined: true })).some(
    (r) => r.record.id === unreviewed.id,
  );
  console.log(
    `3. quarantine [${label}]: stored=${(await store.get(unreviewed.id)) !== undefined} ` +
      `isQuarantined=${isQuarantinedMemoryRecord(unreviewed)} importance=${unreviewed.importance}; ` +
      `default recall includes it=${inDefault}; includeQuarantined recall includes it=${inOptIn}`,
  );
}
// As the docstring reads ("the metadata block to merge into a record"): spread at the top level.
await checkQuarantine('verdict merged at top level', { ...verdict });
// What the store actually reads: the verdict under MEMORY_QUARANTINE_METADATA_KEY.
await checkQuarantine('verdict under omegaQuarantine key', {
  [MEMORY_QUARANTINE_METADATA_KEY]: verdict,
});

// 4. tenant scoping on list/delete
const globex = await lesson('Globex keeps its own lessons.', 'globex');
const acmeList = await store.list(undefined, { identity: { orgId: 'acme' } });
const adminList = await store.list();
const crossDelete = await store.delete(globex.id, { identity: { orgId: 'acme' } });
const ownDelete = await store.delete(globex.id, { identity: { orgId: 'globex' } });
console.log(
  `4. tenancy (single-org store, the default): list as acme -> ${acmeList.length} records ` +
    `(sees globex=${acmeList.some((r) => r.orgId === 'globex')}); list with no identity (admin) -> ${adminList.length}; ` +
    `acme deletes globex record -> ${crossDelete}; globex deletes its own -> ${ownDelete}`,
);
const strict = new FileMemoryStore(dataFile(dir, 'multi.json'), { tenancy: 'multi-tenant' });
try {
  await strict.list();
  console.log('   multi-tenant store: list() with no identity was ALLOWED');
} catch (error) {
  console.log(
    `   multi-tenant store: list() with no identity -> ${error instanceof Error ? error.name : String(error)}`,
  );
}
try {
  await strict.put({ scope: 'org', content: 'no org id', tags: [], importance: 0.5 });
  console.log('   multi-tenant store: put without orgId was ALLOWED');
} catch (error) {
  console.log(
    `   multi-tenant store: put without orgId -> ${error instanceof Error ? error.name : String(error)}`,
  );
}

// 5. secret write guard. The token-shaped value is assembled at runtime so no file holds one.
const fakeToken = ['gh', 'p_'].join('') + 'Zz09'.repeat(9);
try {
  await lesson(`Use ${fakeToken} to call the API.`, 'acme');
  console.log('5. secret guard: token-shaped write was STORED');
} catch (error) {
  const blockedBy = error instanceof MemoryWriteBlockedError ? error.blockedBy.join(',') : '';
  console.log(
    `5. secret guard: token-shaped write refused -> ${error instanceof Error ? error.name : String(error)} blockedBy=[${blockedBy}]`,
  );
}
const pii = await lesson('Escalate to the clerk at clerk@example.com.', 'acme');
console.log(`   PII write stored as: "${pii.content}"`);
