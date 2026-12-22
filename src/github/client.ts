import { z } from 'zod';

/** The few GitHub REST calls the docket and the approval action need. */

const LoginSchema = z.object({ login: z.string().min(1) });
const IssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  user: LoginSchema.nullable(),
  pull_request: z.unknown().optional(),
});
const CommentSchema = z.object({ body: z.string().nullish(), user: LoginSchema.nullable() });
const PermissionSchema = z.object({ permission: z.string() });

export interface Issue {
  number: number;
  title: string;
  body: string;
  author: string;
  isPullRequest: boolean;
}

export interface Comment {
  body: string;
  author: string;
}

export interface GitHubClient {
  getIssue(issueNumber: number): Promise<Issue>;
  /** Open and closed issues (not pull requests) opened by one user. */
  listIssuesBy(creator: string): Promise<Issue[]>;
  createIssue(title: string, body: string): Promise<Issue>;
  listComments(issueNumber: number): Promise<Comment[]>;
  createComment(issueNumber: number, body: string): Promise<void>;
  /** `admin`, `write` (includes maintain), `read` or `none`. */
  permissionOf(login: string): Promise<string>;
}

export interface GitHubClientOptions {
  /** `owner/name`. */
  repo: string;
  token?: string | undefined;
  fetch?: typeof fetch | undefined;
}

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`GitHub API ${status} for ${path}`);
    this.name = 'GitHubApiError';
  }
}

export const RepoNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/);

const PER_PAGE = 100;

function toIssue(raw: z.infer<typeof IssueSchema>): Issue {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? '',
    author: raw.user?.login ?? '',
    isPullRequest: raw.pull_request !== undefined,
  };
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const repo = RepoNameSchema.parse(options.repo);
  const doFetch = options.fetch ?? fetch;

  async function call<T extends z.ZodType>(
    path: string,
    schema: T,
    payload?: Record<string, string>,
  ): Promise<z.infer<T>> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': 'night-court',
      'x-github-api-version': '2022-11-28',
    };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    const response = await doFetch(`https://api.github.com/repos/${repo}/${path}`, {
      method: payload === undefined ? 'GET' : 'POST',
      headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (!response.ok) throw new GitHubApiError(response.status, path);
    return schema.parse(await response.json());
  }

  async function pages<T extends z.ZodType>(path: string, item: T): Promise<z.infer<T>[]> {
    const all: z.infer<T>[] = [];
    const separator = path.includes('?') ? '&' : '?';
    for (let page = 1; ; page++) {
      const batch = await call(
        `${path}${separator}per_page=${PER_PAGE}&page=${page}`,
        z.array(item),
      );
      all.push(...batch);
      if (batch.length < PER_PAGE) return all;
    }
  }

  return {
    async getIssue(issueNumber) {
      return toIssue(await call(`issues/${issueNumber}`, IssueSchema));
    },
    async listIssuesBy(creator) {
      const path = `issues?state=all&creator=${encodeURIComponent(creator)}`;
      const issues = await pages(path, IssueSchema);
      return issues.map(toIssue).filter((issue) => !issue.isPullRequest);
    },
    async createIssue(title, body) {
      return toIssue(await call('issues', IssueSchema, { title, body }));
    },
    async listComments(issueNumber) {
      const comments = await pages(`issues/${issueNumber}/comments`, CommentSchema);
      return comments.map((c) => ({ body: c.body ?? '', author: c.user?.login ?? '' }));
    },
    async createComment(issueNumber, body) {
      await call(`issues/${issueNumber}/comments`, CommentSchema, { body });
    },
    async permissionOf(login) {
      try {
        const path = `collaborators/${encodeURIComponent(login)}/permission`;
        return (await call(path, PermissionSchema)).permission;
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) return 'none';
        throw error;
      }
    },
  };
}
