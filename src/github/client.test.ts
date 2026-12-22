import { describe, expect, it } from 'vitest';
import { createGitHubClient, GitHubApiError } from './client.js';

const issue = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  title: 't',
  body: null,
  state: 'open',
  user: { login: 'owner' },
  ...extra,
});

function fake(...replies: [number, unknown][]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = replies.shift() ?? [500, {}];
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }) as typeof globalThis.fetch;
  const api = createGitHubClient({ repo: 'owner/repo', token: 'test-not-real', fetch });
  return { api, calls };
}

describe('GitHub client', () => {
  it('reads an issue and creates one', async () => {
    const { api, calls } = fake([200, issue(1)], [201, issue(2)]);
    expect(await api.getIssue(1)).toEqual({
      number: 1,
      title: 't',
      body: '',
      author: 'owner',
      isPullRequest: false,
    });
    await api.createIssue('a', 'b');
    expect(calls[0]?.url).toBe('https://api.github.com/repos/owner/repo/issues/1');
    expect(calls[1]?.init).toMatchObject({ method: 'POST', body: '{"title":"a","body":"b"}' });
    expect(calls[0]?.init.headers).toHaveProperty('authorization');
  });

  it('pages through issues and drops pull requests', async () => {
    const full = Array.from({ length: 100 }, (_, i) => issue(i + 1));
    const { api, calls } = fake([200, full], [200, [issue(101, { pull_request: {} })]]);
    expect(await api.listIssuesBy('owner')).toHaveLength(100);
    expect(calls[1]?.url).toContain('creator=owner&per_page=100&page=2');
  });

  it('lists and creates comments', async () => {
    const { api } = fake([200, [{ body: null, user: null }]], [201, { body: 'x', user: null }]);
    expect(await api.listComments(1)).toEqual([{ body: '', author: '' }]);
    await expect(api.createComment(1, 'x')).resolves.toBeUndefined();
  });

  it('reads permissions, treating an unknown user as none', async () => {
    const { api } = fake([200, { permission: 'write' }], [404, {}], [403, {}]);
    expect(await api.permissionOf('dev')).toBe('write');
    expect(await api.permissionOf('ghost')).toBe('none');
    await expect(api.permissionOf('x')).rejects.toThrow(GitHubApiError);
  });

  it('works without a token and rejects a bad repository name', async () => {
    let headers: unknown;
    const fetch = ((_url: string, init: RequestInit) => {
      headers = init.headers;
      return Promise.resolve(new Response('[]'));
    }) as typeof globalThis.fetch;
    await createGitHubClient({ repo: 'o/r', fetch }).listComments(1);
    expect(headers).not.toHaveProperty('authorization');
    expect(() => createGitHubClient({ repo: '../x' })).toThrow();
  });
});
