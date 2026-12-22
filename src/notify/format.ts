import { oneLine, type Report } from '../reporter/index.js';

/** Where a notification points: the docket site (always) and the GitHub issue (when known). */
export interface Links {
  readonly docketUrl: string;
  readonly issueUrl?: string;
}

export type SlackBlock =
  | {
      readonly type: 'header';
      readonly text: { readonly type: 'plain_text'; readonly text: string };
    }
  | { readonly type: 'section'; readonly text: { readonly type: 'mrkdwn'; readonly text: string } }
  | {
      readonly type: 'context';
      readonly elements: readonly { readonly type: 'mrkdwn'; readonly text: string }[];
    };

export interface SlackPayload {
  readonly text: string;
  readonly blocks: readonly SlackBlock[];
}

export interface DiscordEmbed {
  readonly title: string;
  readonly url: string;
  readonly description: string;
  readonly color: number;
  readonly fields: readonly {
    readonly name: string;
    readonly value: string;
    readonly inline: boolean;
  }[];
  readonly footer: { readonly text: string };
}

export interface DiscordPayload {
  /** No mentions of any kind: report text must never ping anyone. */
  readonly allowed_mentions: { readonly parse: readonly [] };
  readonly embeds: readonly DiscordEmbed[];
}

const DISCORD_COLOR = 0x2b6cb0;

/** Escapes the three characters Slack's mrkdwn treats as markup. */
export function escapeSlack(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Stops `@everyone`, `@here` and user or role mentions from resolving. */
export function defuseMentions(text: string): string {
  return text.replaceAll('@', '@​');
}

/** A Markdown link target: parentheses would end the link early. */
function linkTarget(url: string): string {
  return url.replaceAll('(', '%28').replaceAll(')', '%29');
}

function runLabel(report: Report): string {
  return `${report.sample ? '[SAMPLE] ' : ''}Night court ${report.date}`;
}

function statLines(report: Report): readonly (readonly [string, string])[] {
  const h = report.headline;
  const heard =
    h.casesOnDocket === null ? `${h.casesHeard}` : `${h.casesHeard} of ${h.casesOnDocket}`;
  const cost = h.costUsd === null ? 'unknown' : `$${h.costUsd.toFixed(2)}`;
  return [
    ['Cases heard', heard],
    ['Ruled safe', `${h.ruledSafe}`],
    ['Hung juries', `${h.hungJuries}`],
    ['Needs a human', `${h.needsHuman}`],
    ['Fixes merged', `${h.fixesMerged}`],
    ['Model cost', cost],
  ];
}

export function slackPayload(report: Report, links: Links): SlackPayload {
  const h = report.headline;
  const label = escapeSlack(runLabel(report));
  const linkLine = [
    `<${escapeSlack(links.docketUrl)}|Docket site>`,
    ...(links.issueUrl === undefined ? [] : [`<${escapeSlack(links.issueUrl)}|GitHub issue>`]),
  ].join('  ·  ');
  const stats = statLines(report)
    .map(([name, value]) => `*${name}:* ${value}`)
    .join('\n');
  return {
    text: `${label}: ${h.casesHeard} cases heard, ${h.ruledSafe} ruled safe`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: runLabel(report) } },
      { type: 'section', text: { type: 'mrkdwn', text: stats } },
      { type: 'section', text: { type: 'mrkdwn', text: linkLine } },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: `Run ${escapeSlack(oneLine(report.runId, 80))}` }],
      },
    ],
  };
}

export function discordPayload(report: Report, links: Links): DiscordPayload {
  const linkParts = [
    `[Docket site](${linkTarget(links.docketUrl)})`,
    ...(links.issueUrl === undefined ? [] : [`[GitHub issue](${linkTarget(links.issueUrl)})`]),
  ];
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: defuseMentions(runLabel(report)),
        url: links.docketUrl,
        description: linkParts.join('  ·  '),
        color: DISCORD_COLOR,
        fields: statLines(report).map(([name, value]) => ({ name, value, inline: true })),
        footer: { text: defuseMentions(`Run ${oneLine(report.runId, 80)}`) },
      },
    ],
  };
}
