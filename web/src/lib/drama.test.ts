import { describe, expect, it } from 'vitest';
import type { ArgumentView, CaseView } from '../../../src/reporter/model.js';
import type { Trouble } from '../../../src/reporter/night.js';
import {
  caseOfTheNight,
  clip,
  codeLineOf,
  confessionLede,
  confessionOf,
  type ConfessionInput,
  leanedExploitable,
  pickCaseOfTheNight,
  severityRank,
  silenceOf,
  stampOf,
} from './drama';

const arg = (
  side: ArgumentView['side'],
  claims: string[],
  attackPath: string | null = null,
): ArgumentView => ({ side, claims, evidenceRefs: [], attackPath });

const SILENT_DEFENCE = arg('defense', ['UNSURE: no valid argument was produced']);

function makeCase(patch: Partial<CaseView> = {}): CaseView {
  return {
    id: 'case-1',
    page: 'case/case-1.html',
    title: 'Make sure that hashing data is safe here.',
    rule: 'python:S4790',
    severity: 'MEDIUM',
    file: 'src/a.py',
    line: 3,
    sonarIssueKey: 'K1',
    outcome: 'safe',
    verdict: 'SAFE',
    confidence: 0.9,
    pattern: null,
    reasoning: 'It is only a cache key. Nothing secret is hashed.',
    citedPrecedents: [],
    flagged: null,
    evidence: [],
    arguments: [arg('prosecution', ['MD5 is weak.']), arg('defense', ['Only a cache key.'])],
    prNumbers: [],
    mergedPr: null,
    timeline: [],
    ...patch,
  };
}

const PLANTED = makeCase({
  id: 'planted',
  title: 'Enable server certificate validation on this SSL/TLS connection.',
  severity: 'HIGH',
  file: 'src/streamlink/utils/remote_auth.py',
  line: 13,
  outcome: 'needs_human',
  verdict: 'UNSURE',
  confidence: 0.95,
  reasoning:
    'UNSURE because one side produced no valid argument. The judge had said EXPLOITABLE: The function sends credentials with verify=False. This makes a MitM easy.',
  flagged: {
    file: 'src/streamlink/utils/remote_auth.py',
    startLine: 8,
    endLine: 16,
    code: 'def f():\n    res = requests.post(\n        URL,\n        data={},\n        timeout=t,\n        verify=False,\n    )',
  },
  arguments: [
    arg(
      'prosecution',
      ['The function posts to `AUTH_URL` with `verify=False`.', 'Validation is off.'],
      'An attacker on the Wi-Fi intercepts traffic. They read the password.',
    ),
    SILENT_DEFENCE,
  ],
});

describe('severityRank', () => {
  it('orders severities and treats unknown or missing as lowest', () => {
    expect(severityRank('BLOCKER')).toBeGreaterThan(severityRank('HIGH'));
    expect(severityRank('high')).toBe(severityRank('CRITICAL'));
    expect(severityRank('MEDIUM')).toBeGreaterThan(severityRank('LOW'));
    expect(severityRank('WHATEVER')).toBe(0);
    expect(severityRank(null)).toBe(0);
  });
});

describe('pickCaseOfTheNight', () => {
  it('prefers a case the judge leaned exploitable on', () => {
    const blocker = makeCase({
      id: 'b',
      severity: 'BLOCKER',
      outcome: 'needs_human',
      verdict: 'UNSURE',
    });
    expect(leanedExploitable(PLANTED)).toBe(true);
    expect(leanedExploitable(blocker)).toBe(false);
    expect(pickCaseOfTheNight([blocker, PLANTED])?.id).toBe('planted');
  });

  it('else picks the worst case waiting for you', () => {
    const low = makeCase({ id: 'low', severity: 'LOW', outcome: 'hung', verdict: 'UNSURE' });
    const high = makeCase({
      id: 'high',
      severity: 'HIGH',
      outcome: 'needs_human',
      verdict: 'UNSURE',
    });
    expect(pickCaseOfTheNight([makeCase(), low, high])?.id).toBe('high');
  });

  it('then a fix, then the surest safe case, then nothing', () => {
    const fixed = makeCase({ id: 'fixed', outcome: 'fixed', verdict: 'EXPLOITABLE' });
    const sure = makeCase({ id: 'sure', confidence: 1 });
    expect(pickCaseOfTheNight([makeCase(), fixed])?.id).toBe('fixed');
    expect(pickCaseOfTheNight([makeCase(), sure])?.id).toBe('sure');
    expect(pickCaseOfTheNight([])).toBeNull();
  });
});

describe('clip', () => {
  it('keeps up to two short sentences whole', () => {
    expect(clip('One. Two. Three.')).toEqual({ text: 'One. Two.', cut: true });
    expect(clip('Just one.')).toEqual({ text: 'Just one.', cut: false });
  });

  it('cuts long text at a word with an ellipsis and never leaves half a code span', () => {
    const { text, cut } = clip(
      `Calls \`requests.post with a very long argument list\` ${'x '.repeat(80)}`,
      30,
    );
    expect(cut).toBe(true);
    expect(text.endsWith('…')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(30);
    expect((text.split('`').length - 1) % 2).toBe(0);
  });
});

describe('codeLineOf', () => {
  it('returns the flagged line without its trailing comma', () => {
    expect(codeLineOf(PLANTED)).toBe('verify=False');
  });

  it('falls back to the first line, shortens long lines, and handles no snippet', () => {
    const long = 'x'.repeat(80);
    const c = makeCase({
      line: null,
      flagged: { file: 'a', startLine: 1, endLine: 1, code: long },
    });
    expect(codeLineOf(c)).toMatch(/^x{55}…$/);
    expect(codeLineOf(makeCase())).toBeNull();
    expect(
      codeLineOf(makeCase({ flagged: { file: 'a', startLine: 1, endLine: 1, code: '   ' } })),
    ).toBeNull();
  });
});

describe('silenceOf', () => {
  const refused = (reason: string) =>
    makeCase({
      timeline: [
        { at: 't', agent: 'defender', summary: `defender: gemma refused (${reason}); trying x` },
      ],
    });

  it('says why the side was silent, from its own log', () => {
    expect(silenceOf(refused('HTTP 503 after 3 retries'), 'defense')).toMatch(/model was busy/);
    expect(silenceOf(refused('HTTP 429 quota'), 'defense')).toMatch(/free quota/);
    expect(silenceOf(makeCase(), 'prosecution')).toMatch(/prosecutor’s model replied, but not/);
  });
});

describe('caseOfTheNight', () => {
  it('tells the planted case as a transcript from its real words', () => {
    const night = caseOfTheNight([makeCase(), PLANTED]);
    expect(night).not.toBeNull();
    if (night === null) return;
    expect(night.title).toBe('Enable server certificate validation on this SSL/TLS connection');
    expect(night.where).toBe('src/streamlink/utils/remote_auth.py:13');
    expect(night.codeLine).toBe('verify=False');
    expect(night.planted).toMatch(/94cef01a/);
    expect(night.stamp).toEqual({ word: 'Over to you', face: 'needs' });
    expect(night.lines.map((l) => l.role)).toEqual([
      'prosecutor',
      'prosecutor',
      'defender',
      'judge',
      'court',
    ]);
    const [first, attack, defence, judge, court] = night.lines;
    expect(first?.text).toBe('The function posts to `AUTH_URL` with `verify=False`.');
    expect(attack?.text).toBe(
      'An attacker on the Wi-Fi intercepts traffic. They read the password.',
    );
    expect(attack?.cut).toBe(true); // "Validation is off." is left for the case page
    expect(defence?.silent).toBe(true);
    expect(judge?.stance).toEqual({ word: 'Leaned exploitable', face: 'exploit' });
    expect(judge?.sure).toBe('95% sure');
    expect(court?.text).toBe('The defence never made a case, so the court would not rule.');
  });

  it('admits an unreadable judge instead of inventing a ruling', () => {
    const c = makeCase({
      outcome: 'needs_human',
      verdict: 'UNSURE',
      confidence: 0,
      reasoning: 'UNSURE: the judge gave no valid ruling.',
    });
    const night = caseOfTheNight([c]);
    const judge = night?.lines.at(-1);
    expect(judge?.role).toBe('judge');
    expect(judge?.silent).toBe(true);
    expect(night?.where).toBe('src/a.py:3');
  });

  it('shows a safe ruling with its confidence and a tick stamp', () => {
    const night = caseOfTheNight([makeCase({ file: 'src/b.py', line: null })]);
    const judge = night?.lines.at(-1);
    expect(judge?.stance).toEqual({ word: 'Ruled safe', face: 'safe' });
    expect(judge?.sure).toBe('90% sure');
    expect(night?.where).toBe('src/b.py');
    expect(night?.planted).toBeNull();
    expect(caseOfTheNight([])).toBeNull();
  });
});

describe('stampOf', () => {
  it('names the next step for each outcome', () => {
    expect(stampOf(makeCase({ outcome: 'fixed' })).word).toBe('Fixed');
    expect(stampOf(makeCase()).word).toBe('Waits for your tick');
    expect(stampOf(makeCase({ outcome: 'needs_human', verdict: 'EXPLOITABLE' })).word).toBe(
      'Over to you',
    );
    expect(stampOf(makeCase({ outcome: 'needs_human', verdict: null })).word).toBe('Over to you');
  });
});

describe('confessionOf', () => {
  const t = (kind: Trouble['kind'], count: number): Trouble => ({
    kind,
    count,
    title: `${kind} title`,
    handled: `${kind} handled`,
  });

  const unreadable = makeCase({
    id: 'u',
    file: 'src/x/bbc.py',
    line: 105,
    outcome: 'needs_human',
    verdict: 'UNSURE',
    reasoning: 'UNSURE: the judge gave no valid ruling.',
    timeline: [
      {
        at: 't',
        agent: 'defender',
        summary: 'defender: gemma refused (HTTP 503 after 3 retries); trying flash',
      },
      {
        at: 't',
        agent: 'judge',
        summary: 'judge: flash refused (HTTP 429, quota spent for 79296s); trying lite',
      },
    ],
  });

  const input = (
    troubles: Trouble[],
    patch: Partial<ConfessionInput['night']> = {},
  ): ConfessionInput => ({
    cases: [makeCase(), unreadable, PLANTED],
    night: {
      troubles,
      downSeconds: 4874,
      gaps: [{ from: '2026-12-23T13:21:08.456Z', to: '2026-12-23T14:42:22.461Z', seconds: 4874 }],
      openReasons: { u: 'unreadable', planted: 'one_sided' },
      ...patch,
    },
    stats: {
      durationSeconds: 27_000,
      watchChecks: 40,
      agents: [
        { agent: 'judge', models: ['flash', 'lite'], calls: 60 },
        { agent: 'defender', models: ['gemma', 'flash'], calls: 40 },
      ],
    },
  });

  it('admits each trouble with a denominator, a real exhibit and what it means for you', () => {
    const rows = confessionOf(
      input([
        t('model_busy', 29),
        t('restart', 1),
        t('unreadable', 1),
        t('quota', 1),
        t('one_sided', 1),
      ]),
    );
    expect(rows.map((r) => r.kind)).toEqual([
      'unreadable',
      'one_sided',
      'restart',
      'model_busy',
      'quota',
    ]);
    expect(rows[0]).toMatchObject({
      big: '1',
      of: 'of 3 rulings',
      line: 'time the judge mumbled.',
      level: 'red',
      matters: 'This is part of the 2 on your desk.',
      example: {
        quote: 'UNSURE: the judge gave no valid ruling.',
        source: 'the court’s record, bbc.py:105',
      },
      title: 'unreadable title',
      handled: 'unreadable handled',
    });
    expect(rows[1]).toMatchObject({
      admit: 'We let 1 hearing go ahead with only one side heard.',
      example: {
        quote: 'UNSURE: no valid argument was produced',
        source: 'the defender, remote_auth.py:13',
      },
    });
    expect(rows[2]).toMatchObject({
      big: '1h 21m',
      of: 'offline, of 7h 30m',
      line: 'with the lights out.',
      level: 'amber',
      example: { quote: 'Last word 18:51 IST, next word 20:12 IST.' },
    });
    expect(rows[3]).toMatchObject({
      of: 'of 100 model calls',
      example: { quote: 'HTTP 503 after 3 retries', source: 'gemma, to the defender' },
    });
    expect(rows[4]).toMatchObject({
      line: 'model ran out of free quota.',
      of: 'of 3 models used',
      example: { quote: 'HTTP 429, quota spent for 79296s', source: 'flash, to the judge' },
    });
  });

  it('never claims an exhibit it does not have', () => {
    const rows = confessionOf({
      ...input([t('unreadable', 3), t('one_sided', 2), t('model_busy', 1), t('restart', 2)], {
        openReasons: {},
        gaps: [],
        downSeconds: 0,
      }),
      cases: [makeCase()],
    });
    expect(rows.every((r) => r.example === null)).toBe(true);
    expect(rows[0]?.matters).toBe('Each one is on your desk.');
    expect(rows.find((r) => r.kind === 'restart')).toMatchObject({
      big: '2',
      of: 'restarts',
      line: 'times the court went down.',
    });
  });

  it('covers every trouble kind with singular and plural lines', () => {
    const kinds: Trouble['kind'][] = ['gate_failed', 'hung', 'sonar_unreachable', 'not_reached'];
    for (const kind of kinds) {
      const [one] = confessionOf(input([t(kind, 1)]));
      const [many] = confessionOf(input([t(kind, 3)]));
      expect(one?.line).not.toBe(many?.line);
      expect(one?.admit.length).toBeGreaterThan(0);
      expect(one?.matters.length).toBeGreaterThan(0);
    }
    expect(confessionOf(input([t('sonar_unreachable', 2)]))[0]?.of).toBe('of 40 watch checks');
    expect(confessionOf(input([t('restart', 2)]))[0]?.line).toBe(
      'with the lights out, over 2 outages.',
    );
  });
});

describe('confessionLede', () => {
  it('counts in words, then digits', () => {
    expect(confessionLede(0)).toMatch(/^Nothing went wrong/);
    expect(confessionLede(1)).toMatch(/^One thing went wrong/);
    expect(confessionLede(5)).toMatch(/^Five things went wrong/);
    expect(confessionLede(12)).toMatch(/^12 things/);
  });
});
