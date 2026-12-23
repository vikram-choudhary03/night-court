import { readFile } from 'node:fs/promises';
import { ReportSchema, type Report } from '../reporter/index.js';
import type { Channels } from './config.js';
import { discordPayload, slackPayload, type Links } from './format.js';
import { postWebhook, type Channel, type Fetch } from './send.js';

export interface NotifyOptions {
  readonly channels: Channels;
  readonly issueUrl?: string;
  /** The watched repository ("owner/repo"), named in the forecast line. */
  readonly repo?: string;
  readonly dryRun?: boolean;
  readonly fetchFn?: Fetch;
}

export type Outcome =
  | { readonly channel: Channel; readonly status: 'sent' }
  | { readonly channel: Channel; readonly status: 'dry-run'; readonly payload: unknown }
  | { readonly channel: Channel; readonly status: 'failed'; readonly error: string };

interface Plan {
  readonly channel: Channel;
  readonly url: string;
  readonly payload: unknown;
}

/** Reads and validates a report.json written by the reporter. */
export async function readReport(path: string): Promise<Report> {
  const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
  return ReportSchema.parse(raw);
}

/**
 * Sends the morning summary to every configured channel. Unset channels are skipped (no outcome).
 * A failing channel does not stop the other one; its error text is safe to print.
 */
export async function notifyAll(report: Report, options: NotifyOptions): Promise<Outcome[]> {
  const links: Links = {
    docketUrl: report.docketUrl,
    issueUrl: options.issueUrl,
    ...(options.repo === undefined ? {} : { repo: options.repo }),
  };
  const plans: Plan[] = [];
  if (options.channels.slack !== undefined) {
    plans.push({
      channel: 'slack',
      url: options.channels.slack,
      payload: slackPayload(report, links),
    });
  }
  if (options.channels.discord !== undefined) {
    plans.push({
      channel: 'discord',
      url: options.channels.discord,
      payload: discordPayload(report, links),
    });
  }
  const outcomes: Outcome[] = [];
  for (const plan of plans) outcomes.push(await deliver(plan, options));
  return outcomes;
}

async function deliver(plan: Plan, options: NotifyOptions): Promise<Outcome> {
  if (options.dryRun === true)
    return { channel: plan.channel, status: 'dry-run', payload: plan.payload };
  try {
    await postWebhook(plan.channel, plan.url, plan.payload, options.fetchFn);
    return { channel: plan.channel, status: 'sent' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    return { channel: plan.channel, status: 'failed', error: message };
  }
}
