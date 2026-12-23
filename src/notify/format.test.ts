import { describe, expect, it } from 'vitest';
import { defuseMentions, discordPayload, escapeSlack, slackPayload } from './format.js';
import { sampleReport } from './testkit.js';

const links = {
  docketUrl: 'https://example.com/docket/2026-12-21/',
  issueUrl: 'https://github.com/o/r/issues/9',
  repo: 'o/r',
};

const trouble = (n: number) => ({
  kind: 'model_busy',
  count: n,
  title: `outage ${n} @here <b>.`,
  handled: 'switched',
});

describe('escapeSlack', () => {
  it('escapes the markup characters Slack treats specially', () => {
    expect(escapeSlack('a & b <c> <!here>')).toBe('a &amp; b &lt;c&gt; &lt;!here&gt;');
  });
});

describe('defuseMentions', () => {
  it('breaks @-mentions so they cannot ping', () => {
    expect(defuseMentions('@everyone @here')).not.toContain('@everyone');
    expect(defuseMentions('@here')).not.toContain('@here');
  });
});

describe('slackPayload', () => {
  it('tells the forecast, the three numbers and offers the docket as a button', () => {
    const payload = slackPayload(sampleReport(), links);
    expect(payload.blocks.map((block) => block.type)).toEqual([
      'header',
      'section',
      'actions',
      'context',
    ]);
    const text = JSON.stringify(payload);
    expect(text).toContain(
      'Good morning. Overnight forecast for o/r: 3 fixed overnight, 3 need you.',
    );
    expect(text).toContain('*Fixed* 3 · *Ruled safe* 5 · *Needs you* 3');
    expect(text).toContain('Awake 1h 00m');
    expect(text).toContain('Nothing went wrong. We checked.');
    expect(text).toContain('"url":"https://github.com/o/r/issues/9"');
  });

  it('omits the issue button when unknown and marks sample runs', () => {
    const payload = slackPayload(sampleReport({ sample: true }), {
      docketUrl: links.docketUrl,
    });
    const text = JSON.stringify(payload);
    expect(text).not.toContain('GitHub');
    expect(text).toContain('[SAMPLE] Good morning. Overnight forecast: ');
  });

  it('escapes report text in the mrkdwn', () => {
    const payload = slackPayload(sampleReport({ runId: 'run <@U1> & x' }), links);
    expect(JSON.stringify(payload)).toContain('run &lt;@U1&gt; &amp; x');
  });

  it('says how long it was offline and what it survived', () => {
    const base = sampleReport({ troubles: [trouble(29), { ...trouble(1), kind: 'quota' }] });
    const report = {
      ...base,
      headline: {
        ...base.headline,
        durationSeconds: 3600 + 4860,
        downSeconds: 4860,
        restarts: 1,
        fixesMerged: 0,
      },
    };
    const text = JSON.stringify(slackPayload(report, links));
    expect(text).toContain('overcast, no fixes, 3 need you');
    expect(text).toContain(
      'Awake 1h 00m (offline 1h 21m, resumed from checkpoint) · 30 model outages survived',
    );
  });
});

describe('discordPayload', () => {
  it('disables every mention type', () => {
    expect(discordPayload(sampleReport(), links).allowed_mentions).toEqual({ parse: [] });
  });

  it('tells the story in the description, not in stat tiles', () => {
    const [embed] = discordPayload(sampleReport(), links).embeds;
    expect(embed?.url).toBe(links.docketUrl);
    expect(embed?.title).toContain('Overnight forecast for o/r');
    expect(embed?.description).toContain('**Fixed** 3 · **Ruled safe** 5 · **Needs you** 3');
    expect(embed?.description).toContain(
      '[Tick approvals on GitHub](https://github.com/o/r/issues/9)',
    );
    expect(embed).not.toHaveProperty('fields');
  });

  it('adds what went wrong, at most three lines, with mentions defused', () => {
    const report = sampleReport({ troubles: [1, 2, 3, 4, 5].map(trouble) });
    const description = discordPayload(report, links).embeds[0]?.description ?? '';
    expect(description).toContain('⚠ outage 1');
    expect(description).toContain('…and 2 more on the docket site');
    expect(description).not.toContain('outage 4');
    expect(description).not.toContain('@here');
    const text = JSON.stringify(slackPayload(report, links).blocks[1]);
    expect(text).toContain('*What went wrong*');
    expect(text).toContain('&lt;b&gt;');
    expect(text).not.toContain('@here');
  });

  it('defuses mentions in the footer and escapes parentheses in link targets', () => {
    const payload = discordPayload(sampleReport({ runId: 'run @everyone' }), {
      docketUrl: 'https://example.com/a(b)',
    });
    const [embed] = payload.embeds;
    expect(embed?.footer.text).not.toContain('@everyone');
    expect(embed?.description).toContain('a%28b%29');
  });
});
