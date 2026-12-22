import { z } from 'zod';

export const SLACK_WEBHOOK_ENV = 'SLACK_WEBHOOK_URL';
export const DISCORD_WEBHOOK_ENV = 'DISCORD_WEBHOOK_URL';

/** An https URL, the only scheme a webhook or a link in a notification may use. */
export const HttpsUrl = z.url({ protocol: /^https$/ });

export interface Channels {
  readonly slack?: string;
  readonly discord?: string;
}

/**
 * Reads the webhook URLs. Unset or blank means the channel is off. A malformed value is an
 * error, but the message names the variable only: the URL itself is a secret and never echoed.
 */
export function readChannels(env: Readonly<Record<string, string | undefined>>): Channels {
  return {
    slack: readWebhook(env, SLACK_WEBHOOK_ENV),
    discord: readWebhook(env, DISCORD_WEBHOOK_ENV),
  };
}

function readWebhook(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return undefined;
  const parsed = HttpsUrl.safeParse(raw);
  if (!parsed.success) throw new Error(`${name} must be an https URL`);
  return parsed.data;
}
