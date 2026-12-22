import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { approve, type ApproveDeps } from '../approval/approve.js';
import { createSonarClient } from '../sonar/index.js';
import { runCommand, settings, type DocketCliDeps } from './docket-env.js';

export interface ApproveCliDeps extends DocketCliDeps {
  readonly sonar?: ApproveDeps['sonar'];
}

/** Run by .github/workflows/approve.yml; the event is read from GITHUB_EVENT_PATH. */
export function approveMain(deps: ApproveCliDeps = {}): Promise<number> {
  return runCommand(deps, async () => {
    const { env, github, repo, author, sonarProject, botLogin, out } = settings({}, deps);
    if (!env.GITHUB_EVENT_PATH) throw new Error('GITHUB_EVENT_PATH is not set');
    const payload: unknown = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
    const sonar = deps.sonar ?? createSonarClient({ cacheRoot: false });
    const result = await approve(payload, {
      github,
      sonar,
      repo,
      docketAuthor: author,
      sonarProject,
      botLogin,
    });
    if (result.status === 'ignored') {
      out(`Nothing to do: ${result.reason}`);
      return 0;
    }
    out(`Approved ${result.approved.length}, failed ${result.failed.length}`);
    return result.failed.length === 0 ? 0 : 1;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await approveMain();
}
