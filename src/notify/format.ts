import { oneLine, type Report } from '../reporter/index.js';
import { morningStory } from '../reporter/issue.js';

/** Where a notification points: the docket site (always) and the GitHub issue (when known). */
export interface Links {
  readonly docketUrl: string;
  readonly issueUrl?: string;
  /** The repo the court watched ("owner/repo"), for the forecast line; optional. */
  readonly repo?: string;
}

export type SlackBlock =
  | {
      readonly type: 'header';
      readonly text: { readonly type: 'plain_text'; readonly text: string };
    }
  | { readonly type: 'section'; readonly text: { readonly type: 'mrkdwn'; readonly text: string } }
  | {
      readonly type: 'actions';
      readonly elements: readonly {
        readonly type: 'button';
        readonly text: { readonly type: 'plain_text'; readonly text: string };
        readonly url: string;
        readonly style?: 'primary';
      }[];
    }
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

/** "Good morning. Overnight forecast for owner/repo: overcast, no fixes, 19 need you." */
function forecast(report: Report, links: Links): string {
  const where = links.repo === undefined ? '' : ` for ${oneLine(links.repo, 100)}`;
  const sample = report.sample ? '[SAMPLE] ' : '';
  return `${sample}Good morning. Overnight forecast${where}: ${morningStory(report).sky}.`;
}

/** "Fixed 0 · Ruled safe 29 · Needs you 19", with the label wrapped by `bold`. */
function numbers(report: Report, bold: (label: string) => string): string {
  const s = morningStory(report);
  return [
    `${bold('Fixed')} ${s.fixed}`,
    `${bold('Ruled safe')} ${s.ruledSafe}`,
    `${bold('Needs you')} ${s.needsYou}`,
  ].join(' · ');
}

/** At most this many "what went wrong" lines in a chat message; the docket site has them all. */
const MAX_TROUBLES = 3;

/** "What went wrong", one plain line each, worst first; undefined when nothing did. */
function troubleLines(report: Report): string[] | undefined {
  const all = morningStory(report).troubles;
  if (all.length === 0) return undefined;
  const shown = all.slice(0, MAX_TROUBLES).map((t) => `⚠ ${oneLine(t.title, 200)}`);
  const more = all.length - shown.length;
  return more > 0 ? [...shown, `…and ${more} more on the docket site`] : shown;
}

export function slackPayload(report: Report, links: Links): SlackPayload {
  const s = morningStory(report);
  const headline = defuseMentions(forecast(report, links));
  const troubles = troubleLines(report) ?? ['Nothing went wrong. We checked.'];
  const story = [
    numbers(report, (label) => `*${label}*`),
    escapeSlack(s.awake),
    '',
    '*What went wrong*',
    ...troubles.map((t) => defuseMentions(escapeSlack(t))),
  ].join('\n');
  return {
    text: `${escapeSlack(headline)} Fixed ${s.fixed}, ruled safe ${s.ruledSafe}, needs you ${s.needsYou}.`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: oneLine(headline, 150) } },
      { type: 'section', text: { type: 'mrkdwn', text: story } },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'Open the docket' },
            url: links.docketUrl,
            style: 'primary',
          },
          ...(links.issueUrl === undefined
            ? []
            : [
                {
                  type: 'button' as const,
                  text: { type: 'plain_text' as const, text: 'Tick approvals on GitHub' },
                  url: links.issueUrl,
                },
              ]),
        ],
      },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: `Run ${escapeSlack(oneLine(report.runId, 80))}` }],
      },
    ],
  };
}

export function discordPayload(report: Report, links: Links): DiscordPayload {
  const s = morningStory(report);
  const linkParts = [
    `**[Open the docket →](${linkTarget(links.docketUrl)})**`,
    ...(links.issueUrl === undefined
      ? []
      : [`[Tick approvals on GitHub](${linkTarget(links.issueUrl)})`]),
  ];
  const troubles = troubleLines(report) ?? ['Nothing went wrong. We checked.'];
  const description = [
    numbers(report, (label) => `**${label}**`),
    s.awake,
    '',
    '**What went wrong**',
    ...troubles,
    '',
    linkParts.join('  ·  '),
  ].join('\n');
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: defuseMentions(oneLine(forecast(report, links), 250)),
        url: links.docketUrl,
        description: defuseMentions(description),
        color: DISCORD_COLOR,
        footer: { text: defuseMentions(`Run ${oneLine(report.runId, 80)}`) },
      },
    ],
  };
}
