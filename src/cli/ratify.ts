import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ratifyApprovals, type RatifyDeps } from '../approval/ratify.js';
import { PrecedentMemory } from '../precedents/index.js';
import { runCommand, settings, SHARED_OPTIONS, type DocketCliDeps } from './docket-env.js';

export interface RatifyCliDeps extends DocketCliDeps {
  readonly memory?: RatifyDeps['memory'];
}

/** `npm run ratify [-- --issue <n>]`: ratifies what the approval action recorded. Idempotent. */
export function ratifyMain(args: readonly string[], deps: RatifyCliDeps = {}): Promise<number> {
  return runCommand(deps, async () => {
    const { values } = parseArgs({
      args: [...args],
      options: { ...SHARED_OPTIONS, issue: { type: 'string' }, store: { type: 'string' } },
    });
    const issueNumber = values.issue === undefined ? undefined : Number(values.issue);
    if (issueNumber !== undefined && !(Number.isInteger(issueNumber) && issueNumber > 0)) {
      throw new Error('--issue must be a positive integer');
    }
    const { github, author, sonarProject, botLogin, out } = settings(values, deps);
    const memory = deps.memory ?? new PrecedentMemory({ storePath: values.store });
    const outcomes = await ratifyApprovals(
      { github, memory, docketAuthor: author, sonarProject, botLogin },
      issueNumber,
    );
    for (const o of outcomes) {
      out(`#${o.issue} ${o.caseId}: ${o.status} ${o.precedentId ?? ''}`.trimEnd());
    }
    if (outcomes.length === 0) out('No recorded approvals.');
    // A missing precedent means this machine's store is not the one the court wrote.
    return outcomes.some((o) => o.status === 'no_precedent') ? 1 : 0;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await ratifyMain(process.argv.slice(2));
}
