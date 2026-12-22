/** Settings the three docket commands share. */
import { ACTION_LOGIN } from '../approval/records.js';
import { createGitHubClient, RepoNameSchema, type GitHubClient } from '../github/client.js';

export const DEFAULT_REPO = 'vikram-choudhary03/night-court';
export const DEFAULT_SONAR_PROJECT = 'vikram-choudhary03_streamlink';

export interface DocketCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly out?: (text: string) => void;
  readonly err?: (text: string) => void;
  readonly github?: GitHubClient;
}

export interface Flags {
  repo?: string | undefined;
  author?: string | undefined;
  'sonar-project'?: string | undefined;
  'bot-login'?: string | undefined;
}

export const SHARED_OPTIONS = {
  repo: { type: 'string' },
  author: { type: 'string' },
  'sonar-project': { type: 'string' },
  'bot-login': { type: 'string' },
} as const;

export function settings(flags: Flags, deps: DocketCliDeps) {
  const env = deps.env ?? process.env;
  // An unset repository variable reaches the workflow as an empty string.
  const repo = RepoNameSchema.parse(flags.repo || env.GITHUB_REPOSITORY || DEFAULT_REPO);
  return {
    env,
    repo,
    author: flags.author || env.DOCKET_AUTHOR || (repo.split('/')[0] ?? ''),
    sonarProject: flags['sonar-project'] || env.DOCKET_SONAR_PROJECT || DEFAULT_SONAR_PROJECT,
    botLogin: flags['bot-login'] || ACTION_LOGIN,
    github: deps.github ?? createGitHubClient({ repo, token: env.GITHUB_TOKEN || env.GH_TOKEN }),
    out: deps.out ?? ((text: string) => console.log(text)),
    err: deps.err ?? ((text: string) => console.error(text)),
  };
}

export type Settings = ReturnType<typeof settings>;

/** Runs one command, turning a thrown error into exit code 1. */
export async function runCommand(
  deps: DocketCliDeps,
  task: () => Promise<number>,
): Promise<number> {
  try {
    return await task();
  } catch (error) {
    const err = deps.err ?? ((text: string) => console.error(text));
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
