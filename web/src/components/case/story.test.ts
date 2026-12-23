import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CourtEvent } from '../../../../src/contracts/index.js';
import { loadFixtureInputs } from '../../../../src/reporter/index.js';
import { buildRunView, type ArgumentView, type CaseView } from '../../../../src/reporter/model.js';
import {
  beatsOf,
  caseEvents,
  firstSentence,
  heardSpan,
  hhmm,
  hhmmss,
  logLines,
  severitySize,
  severityWord,
  sideOf,
  verdictOf,
} from './story';

const arg = (side: ArgumentView['side'], claims: string[]): ArgumentView => ({
  side,
  claims,
  evidenceRefs: [],
  attackPath: null,
});

const BOTH_ARGUED = [arg('prosecution', ['It leaks.']), arg('defense', ['It does not.'])];

function makeCase(patch: Partial<CaseView> = {}): CaseView {
  return {
    id: 'case-1',
    page: 'case/case-1.html',
    title: 'Weak hash',
    rule: 'python:S4790',
    severity: 'MEDIUM',
    file: 'src/a.py',
    line: 3,
    sonarIssueKey: null,
    outcome: 'safe',
    verdict: 'SAFE',
    confidence: 0.95,
    pattern: null,
    reasoning: 'MD5 is a cache key here. It protects nothing.',
    citedPrecedents: [],
    flagged: null,
    evidence: [],
    arguments: BOTH_ARGUED,
    prNumbers: [],
    mergedPr: null,
    timeline: [],
    ...patch,
  };
}

let clock = 0;
function ev(
  agent: string,
  type: string,
  summary: string,
  data?: Record<string, unknown>,
): CourtEvent {
  clock += 1;
  return {
    ts: new Date(Date.UTC(2026, 11, 23, 9, 0, clock)).toISOString(),
    runId: 'run-1',
    caseId: 'case-1',
    agent,
    type,
    summary,
    ...(data === undefined ? {} : { data }),
  } as CourtEvent;
}

describe('firstSentence', () => {
  it('splits at the first real sentence end', () => {
    expect(firstSentence('  It is safe. The key is public.  ')).toEqual({
      first: 'It is safe.',
      rest: 'The key is public.',
    });
  });

  it('ignores dots in code and abbreviations', () => {
    const text = 'It calls `a.b` e.g. Twice here. Then stops.';
    expect(firstSentence(text)).toEqual({
      first: 'It calls `a.b` e.g. Twice here.',
      rest: 'Then stops.',
    });
  });

  it('returns the whole text when there is one sentence', () => {
    expect(firstSentence('Only one')).toEqual({ first: 'Only one', rest: '' });
  });
});

describe('verdictOf', () => {
  it('words a fixed case', () => {
    const v = verdictOf(makeCase({ outcome: 'fixed', verdict: 'EXPLOITABLE', confidence: 0.88 }));
    expect(v).toMatchObject({
      face: 'fixed',
      word: 'Fixed',
      sure: 'The judge was 88% sure.',
      why: 'MD5 is a cache key here.',
      more: 'It protects nothing.',
    });
  });

  it('falls back to a default why for a fixed case with no reasoning', () => {
    const v = verdictOf(makeCase({ outcome: 'fixed', reasoning: '', confidence: null }));
    expect(v.why).toBe('Tirion opened a fix and the SonarQube quality gate passed.');
    expect(v.sure).toBeNull();
  });

  it('words a safe ruling and asks for a tick', () => {
    const v = verdictOf(makeCase());
    expect(v).toMatchObject({ face: 'safe', word: 'Ruled safe', tail: 'waits for your tick' });
    expect(v.sure).toBe('The judge was 95% sure.');
    expect(verdictOf(makeCase({ reasoning: '' })).why).toBe(
      'The judge found no way to exploit it.',
    );
  });

  it('says an unreadable ruling plainly', () => {
    const v = verdictOf(
      makeCase({
        outcome: 'needs_human',
        verdict: 'UNSURE',
        confidence: 0,
        reasoning: 'UNSURE: the judge gave no valid ruling.',
      }),
    );
    expect(v).toMatchObject({ face: 'needs', word: 'Unsure', sure: null, more: '' });
    expect(v.why).toMatch(/could not be read/);
  });

  it('explains a one-sided hearing and names the silent side', () => {
    const c = makeCase({
      outcome: 'needs_human',
      verdict: 'UNSURE',
      confidence: 0.95,
      reasoning:
        'UNSURE because one side produced no valid argument. The judge had said EXPLOITABLE: It sends creds over HTTP. Anyone can read them.',
      arguments: [
        arg('prosecution', ['It leaks.']),
        arg('defense', ['UNSURE: no valid argument (model failed)']),
      ],
    });
    const v = verdictOf(c);
    expect(v.sure).toBe(
      'The judge leaned EXPLOITABLE, 95% sure, but the defence gave no usable argument, so the court would not rule.',
    );
    expect(v.why).toBe('It sends creds over HTTP.');
    expect(v.more).toBe('Anyone can read them.');
    expect(v.todo).toMatch(/looks real/);
  });

  it('keeps the logged reason when both sides were silent or both spoke', () => {
    const c = makeCase({
      outcome: 'needs_human',
      verdict: 'UNSURE',
      confidence: null,
      reasoning:
        'UNSURE because one side produced no valid argument. The judge had said SAFE: Fine here.',
    });
    const v = verdictOf(c);
    expect(v.sure).toBe(
      'The judge leaned SAFE, but one side produced no valid argument, so the court would not rule.',
    );
    expect(v.todo).toBe('Read both sides, then decide on the GitHub docket issue.');
  });

  it('words an exploitable ruling with and without a failed fix', () => {
    const base = { outcome: 'needs_human' as const, verdict: 'EXPLOITABLE' as const };
    expect(verdictOf(makeCase(base)).tail).toBe('needs a fix');
    expect(verdictOf(makeCase({ ...base, prNumbers: [7] })).tail).toBe('and the fix did not pass');
    expect(verdictOf(makeCase({ ...base, reasoning: '' })).why).toBe(
      'The judge found a way to exploit it.',
    );
  });

  it('words a hung jury and an unsure ruling', () => {
    const hung = verdictOf(makeCase({ outcome: 'hung', verdict: 'UNSURE', confidence: 0.52 }));
    expect(hung).toMatchObject({ word: 'Hung jury', sure: 'The judge was 52% sure.' });
    const unsure = verdictOf(
      makeCase({ outcome: 'needs_human', verdict: 'UNSURE', confidence: 0, reasoning: '' }),
    );
    expect(unsure).toMatchObject({
      word: 'Unsure',
      sure: null,
      why: 'The court could not decide.',
    });
  });
});

describe('severity', () => {
  it('words a severity', () => {
    expect(severityWord('HIGH')).toBe('High');
    expect(severityWord(null)).toBe('No severity');
  });

  it.each([
    ['BLOCKER', 'size-3'],
    ['HIGH', 'size-2.5'],
    ['CRITICAL', 'size-2.5'],
    ['MEDIUM', 'size-2'],
    ['MAJOR', 'size-2'],
    ['LOW', 'size-1.5'],
    [null, 'size-1.5'],
  ])('draws %s as %s', (severity, size) => {
    expect(severitySize(severity)).toBe(size);
  });
});

describe('sideOf', () => {
  it('recognises a missing or placeholder argument as empty', () => {
    expect(sideOf([], 'defense')).toEqual({ argument: null, empty: true });
    expect(sideOf([arg('defense', [])], 'defense').empty).toBe(true);
    expect(sideOf([arg('defense', ['UNSURE: no valid argument'])], 'defense').empty).toBe(true);
    const real = arg('defense', ['Fine.']);
    expect(sideOf([real], 'defense')).toEqual({ argument: real, empty: false });
  });
});

describe('beatsOf', () => {
  it('turns the hearing into beats and drops started lines and bookkeeping', () => {
    const c = makeCase({ verdict: 'SAFE', confidence: 0.9 });
    const events = [
      ev('bailiff', 'case.opened', 'HIGH python:S4790 in src/a.py'),
      ev('investigator', 'step.started', 'investigating'),
      ev('system', 'heartbeat', 'alive'),
      ev('system', 'cost', '$0.01'),
      ev('investigator', 'step.completed', 'collected 4 evidence items'),
      ev('prosecutor', 'handoff', 'prosecution: The `md5` call is weak'),
      ev('defender', 'step.completed', 'defense: UNSURE: no valid argument'),
      ev('bailiff', 'step.completed', 'done'),
      ev('judge', 'step.completed', 'done'),
      ev('judge', 'ruling', 'SAFE (0.9): weak-hash', { verdict: 'SAFE', confidence: 0.9 }),
      ev('clerk', 'step.completed', 'Queued for a human'),
    ];
    const beats = beatsOf(events, c);
    expect(beats.map((b) => [b.who, b.text])).toEqual([
      ['Investigator', 'Gathered 4 pieces of evidence'],
      ['Prosecution', 'Argued “The md5 call is weak”'],
      ['Defence', 'Produced no usable argument'],
      ['Judge', 'Ruled safe, 90% sure → sent to you'],
    ]);
    expect(beats.every((b) => b.note === null)).toBe(true);
  });

  it('translates "UNSURE (0): other" into plain words', () => {
    const c = makeCase({ outcome: 'needs_human', verdict: 'UNSURE', confidence: 0, reasoning: '' });
    const ruling = ev('judge', 'ruling', 'UNSURE (0): other', { verdict: 'UNSURE', confidence: 0 });
    expect(beatsOf([ruling], c)[0]?.text).toBe('Ruled unsure');
    const exploit = ev('judge', 'ruling', 'EXPLOITABLE (0.8): x', {
      verdict: 'EXPLOITABLE',
      confidence: 0.8,
    });
    expect(beatsOf([exploit], c)[0]?.text).toBe('Ruled exploitable, 80% sure');
    const unknown = ev('judge', 'ruling', 'odd ruling', { verdict: 42 });
    expect(beatsOf([unknown], makeCase({ verdict: null }))[0]?.text).toBe('Odd ruling');
  });

  it('words unreadable and one-sided rulings', () => {
    const ruling = ev('judge', 'ruling', 'UNSURE (0): other');
    const unreadable = makeCase({ reasoning: 'UNSURE: the judge gave no valid ruling.' });
    expect(beatsOf([ruling], unreadable)[0]?.text).toBe('Could not give a readable ruling');
    const oneSided = makeCase({
      reasoning: 'UNSURE because x. The judge had said SAFE: fine.',
      arguments: [arg('prosecution', []), arg('defense', ['Fine.'])],
    });
    expect(beatsOf([ruling], oneSided)[0]?.text).toBe(
      'Leaned SAFE, but the prosecution gave no usable argument, so: unsure',
    );
    const bothSpoke = makeCase({ reasoning: 'UNSURE because x. The judge had said SAFE: fine.' });
    expect(beatsOf([ruling], bothSpoke)[0]?.text).toBe(
      'Leaned SAFE, but one side gave no usable argument, so: unsure',
    );
  });

  it('notes a model switch on the next beat of that agent', () => {
    const c = makeCase();
    const beats = beatsOf(
      [
        ev(
          'defender',
          'model.fallback',
          'defender: gemma-4 refused (HTTP 503 after 3 retries); trying gemini-2.5-flash',
        ),
        ev('defender', 'handoff', 'defense: It is fine'),
        ev('prosecutor', 'model.fallback', 'prosecutor: a refused (HTTP 429 quota); trying b'),
        ev('prosecutor', 'handoff', 'prosecution: It leaks'),
        ev(
          'investigator',
          'model.fallback',
          'investigator: a refused (timeout after 60s); trying b',
        ),
        ev('investigator', 'step.completed', 'looked around'),
        ev('judge', 'model.fallback', 'judge: a refused (boom); no model left'),
        ev('clerk', 'model.fallback', 'something odd happened'),
      ],
      c,
    );
    expect(beats.map((b) => [b.who, b.text, b.note])).toEqual([
      ['Defence', 'Argued “It is fine”', 'first model was busy; switched to gemini-2.5-flash'],
      ['Prosecution', 'Argued “It leaks”', 'first model ran out of quota; switched to b'],
      ['Investigator', 'Looked around', 'first model timed out; switched to b'],
      ['Judge', 'Model trouble', 'its model failed and no other was left'],
      ['Clerk', 'Model trouble', 'its first model failed; it switched models'],
    ]);
  });

  it('words crashes, resumes, other agents and unknown events', () => {
    const c = makeCase();
    const beats = beatsOf(
      [
        ev('system', 'run.crashed_detected', 'pid gone'),
        ev('system', 'step.resumed', 'resumed'),
        ev('verifier', 'step.completed', 'SonarQube: issue gone'),
        ev('clerk', 'step.completed', 'filed the record'),
        ev('clerk', 'step.completed', 'queued for a human'),
        ev('fixer', 'handoff', 'opened PR #41'),
        ev('reporter', 'appeal', ''),
        ev('mystery', 'hung_jury', 'no agreement'),
      ],
      c,
    );
    expect(beats.map((b) => [b.who, b.text])).toEqual([
      ['Court', 'The court went down here'],
      ['Court', 'Back up; resumed from the last checkpoint'],
      ['SonarQube', 'Issue gone'],
      ['Clerk', 'Filed the record'],
      ['Clerk', 'Sent to you'],
      ['Tirion', 'Opened PR #41'],
      ['Reporter', 'Appeal'],
      ['mystery', 'No agreement'],
    ]);
  });

  it('keeps an investigator line without an evidence count', () => {
    const beats = beatsOf([ev('investigator', 'step.completed', 'read the file')], makeCase());
    expect(beats[0]?.text).toBe('Read the file');
  });
});

describe('raw log and timing', () => {
  it('keeps the raw log lines, one line each', () => {
    const e = ev('judge', 'ruling', 'SAFE\n(0.9)');
    const blank = ev('clerk', 'handoff', '');
    expect(logLines([e, blank])).toEqual([
      { at: e.ts, agent: 'judge', type: 'ruling', summary: 'SAFE (0.9)' },
      { at: blank.ts, agent: 'clerk', type: 'handoff', summary: 'handoff' },
    ]);
  });

  it('formats IST times and the hearing span', () => {
    expect(hhmm('2026-12-23T09:00:00Z')).toBe('14:30');
    expect(hhmmss('2026-12-23T09:00:05Z')).toBe('14:30:05');
    const at = (ts: string) => ({ ...ev('judge', 'ruling', 'x'), ts });
    expect(heardSpan([])).toBeNull();
    expect(heardSpan([at('2026-12-23T09:00:00Z'), at('2026-12-23T09:00:30Z')])).toBe(
      'Heard 14:30–14:30 IST, 30 s',
    );
    expect(heardSpan([at('2026-12-23T09:00:00Z'), at('2026-12-23T09:05:00Z')])).toBe(
      'Heard 14:30–14:35 IST, 5 min',
    );
  });
});

describe('caseEvents', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads the sample run and keeps one case without cost lines', async () => {
    vi.stubEnv('NC_RUN_DIR', '');
    const view = buildRunView(await loadFixtureInputs());
    const first = view.cases[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    const events = await caseEvents(first);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.caseId === first.id && e.type !== 'cost')).toBe(true);
    expect(beatsOf(events, first).length).toBeGreaterThan(0);
  });
});
