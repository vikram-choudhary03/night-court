import { describe, expect, it } from 'vitest';
import { defuseMentions, discordPayload, escapeSlack, slackPayload } from './format.js';
import { sampleReport } from './testkit.js';

const links = {
  docketUrl: 'https://example.com/docket/2026-12-21/',
  issueUrl: 'https://github.com/o/r/issues/9',
};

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
  it('builds header, stats, links and context blocks', () => {
    const payload = slackPayload(sampleReport(), links);
    expect(payload.blocks.map((block) => block.type)).toEqual([
      'header',
      'section',
      'section',
      'context',
    ]);
    const text = JSON.stringify(payload);
    expect(text).toContain('<https://github.com/o/r/issues/9|GitHub issue>');
    expect(text).toContain('Cases heard:* 12 of 14');
  });

  it('omits the issue link when unknown and marks sample runs', () => {
    const payload = slackPayload(sampleReport({ sample: true }), {
      docketUrl: links.docketUrl,
    });
    const text = JSON.stringify(payload);
    expect(text).not.toContain('GitHub issue');
    expect(text).toContain('[SAMPLE]');
  });

  it('escapes report text in the mrkdwn', () => {
    const payload = slackPayload(sampleReport({ runId: 'run <@U1> & x' }), links);
    expect(JSON.stringify(payload)).toContain('run &lt;@U1&gt; &amp; x');
  });

  it('shows an unknown cost and an unknown docket count', () => {
    const base = sampleReport();
    const payload = slackPayload(
      { ...base, headline: { ...base.headline, costUsd: null, casesOnDocket: null } },
      links,
    );
    const text = JSON.stringify(payload);
    expect(text).toContain('Model cost:* unknown');
    expect(text).toContain('Cases heard:* 12');
  });
});

describe('discordPayload', () => {
  it('disables every mention type', () => {
    expect(discordPayload(sampleReport(), links).allowed_mentions).toEqual({ parse: [] });
  });

  it('builds an embed with stat fields and links', () => {
    const [embed] = discordPayload(sampleReport(), links).embeds;
    expect(embed?.url).toBe(links.docketUrl);
    expect(embed?.description).toContain('[GitHub issue](https://github.com/o/r/issues/9)');
    expect(embed?.fields).toHaveLength(6);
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
