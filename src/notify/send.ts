export type Channel = 'slack' | 'discord';

/** The subset of `fetch` the sender uses; tests inject a mock, so no real webhook is ever called. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

const LABEL: Readonly<Record<Channel, string>> = { slack: 'Slack', discord: 'Discord' };

/**
 * POSTs one JSON payload to a webhook. Errors never include the URL, because a webhook URL is a
 * secret: they name the channel and the HTTP status only. Redirects are refused so the request
 * cannot be bounced to another host.
 */
export async function postWebhook(
  channel: Channel,
  url: string,
  body: unknown,
  fetchFn: Fetch = fetch,
): Promise<void> {
  const label = LABEL[channel];
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error(`${label} webhook request failed (no response)`);
  }
  if (!response.ok) throw new Error(`${label} webhook answered HTTP ${response.status}`);
}
