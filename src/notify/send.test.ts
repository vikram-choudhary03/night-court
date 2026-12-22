import { describe, expect, it } from 'vitest';
import { postWebhook, type Fetch } from './send.js';

const URL_ = 'https://hooks.slack.test/services/T000/B000/placeholder';
const body = { text: 'hello' };

function recorder(status: number): {
  fetchFn: Fetch;
  calls: { url: string; init: RequestInit }[];
} {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status });
  };
  return { fetchFn, calls };
}

describe('postWebhook', () => {
  it('POSTs the JSON body and refuses redirects', async () => {
    const { fetchFn, calls } = recorder(200);
    await postWebhook('slack', URL_, body, fetchFn);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(URL_);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe(JSON.stringify(body));
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('reports a non-2xx answer by channel and status only', async () => {
    const { fetchFn } = recorder(500);
    await expect(postWebhook('discord', URL_, body, fetchFn)).rejects.toThrow(
      'Discord webhook answered HTTP 500',
    );
  });

  it('reports a network failure without echoing the URL', async () => {
    const fetchFn: Fetch = async () => {
      throw new Error(`socket hang up for ${URL_}`);
    };
    const failure = postWebhook('slack', URL_, body, fetchFn);
    await expect(failure).rejects.toThrow('Slack webhook request failed (no response)');
    await expect(failure).rejects.not.toThrow(URL_);
  });
});
