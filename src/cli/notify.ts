import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { HttpsUrl, readChannels } from '../notify/config.js';
import { notifyAll, readReport, type Outcome } from '../notify/notify.js';
import type { Fetch } from '../notify/send.js';

export const NOTIFY_USAGE = `Usage: npm run notify -- --report <report.json> [options]

  --report <file>     report.json written by npm run report (required)
  --issue-url <url>   link to the GitHub issue to include (https)
  --dry-run           print the Slack and Discord payloads; send nothing
  -h, --help          show this help

Sends to SLACK_WEBHOOK_URL and DISCORD_WEBHOOK_URL when set; unset channels are skipped.`;

const OPTIONS = {
  report: { type: 'string' },
  'issue-url': { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, strict: true, allowPositionals: false })
    .values;
}
type Values = ReturnType<typeof parse>;

export interface NotifyCliDeps {
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: Fetch;
}

function render(outcome: Outcome): string {
  switch (outcome.status) {
    case 'sent':
      return `${outcome.channel}: sent`;
    case 'failed':
      return `${outcome.channel}: failed (${outcome.error})`;
    case 'dry-run':
      return `${outcome.channel} payload:\n${JSON.stringify(outcome.payload, null, 2)}`;
  }
}

/** `npm run notify`: sends the morning summary. Returns the process exit code. */
export async function notifyMain(
  args: readonly string[],
  deps: NotifyCliDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text));
  const err = deps.err ?? ((text: string) => console.error(text));
  let values: Values;
  try {
    values = parse(args);
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n\n${NOTIFY_USAGE}`);
    return 2;
  }
  if (values.help) {
    out(NOTIFY_USAGE);
    return 0;
  }
  if (values.report === undefined) {
    err(`--report is required\n\n${NOTIFY_USAGE}`);
    return 2;
  }
  const issueArg = values['issue-url'];
  const issueUrl = issueArg === undefined ? undefined : HttpsUrl.safeParse(issueArg);
  if (issueUrl !== undefined && !issueUrl.success) {
    err(`--issue-url must be an https URL\n\n${NOTIFY_USAGE}`);
    return 2;
  }
  try {
    const env = deps.env ?? process.env;
    const channels = readChannels(env);
    const report = await readReport(resolve(values.report));
    const repo = env['TARGET_GH_REPO'];
    const outcomes = await notifyAll(report, {
      channels,
      issueUrl: issueUrl?.success === true ? issueUrl.data : undefined,
      ...(repo === undefined || repo === '' ? {} : { repo }),
      dryRun: values['dry-run'],
      fetchFn: deps.fetchFn,
    });
    if (outcomes.length === 0) out('No webhook configured; nothing to send.');
    for (const outcome of outcomes) out(render(outcome));
    return outcomes.some((outcome) => outcome.status === 'failed') ? 1 : 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await notifyMain(process.argv.slice(2));
}
