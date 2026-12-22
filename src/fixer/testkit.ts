import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Case, Ruling } from '../contracts/index.js';
import type { FixerCheckpoint, FixerProgress } from './checkpoint.js';
import type { FixerDeps, FixerEvent } from './fixer.js';

/**
 * Test helpers: a temp git repo with a bare "origin", plus fake `tirion` and `gh` executables.
 * Nothing here touches a real fork. Fake behaviour is driven by files in `fakeDir`:
 *   tirion-exits  one exit code per line, consumed in order (default 0)
 *   tirion-edit   present: a successful run writes the file's content to fix.txt
 *   tirion-commit present: a successful run commits its own edit
 *   tirion-model  effective_model to report (default claude-sonnet-5-5)
 *   pr            present: `gh pr list` reports PR #7 as open
 *   gh-fail       present: every gh call fails
 *   gh-create-fail present: `gh pr create` fails
 */
const FAKE_TIRION = (dir: string) => `#!/bin/sh
D='${dir}'
out=""; cd_dir=""; sid=""; mode="new"
while [ $# -gt 0 ]; do
  case "$1" in
    --result-file) out="$2"; shift ;;
    --cd) cd_dir="$2"; shift ;;
    --resume) sid="$2"; mode="resume"; shift ;;
    --session-id) sid="$2"; shift ;;
  esac
  shift
done
echo "$mode $sid" >> "$D/tirion-calls"
n=$(wc -l < "$D/tirion-calls")
cat > "$D/prompt-$n"
code=0
if [ -s "$D/tirion-exits" ]; then
  code=$(head -n 1 "$D/tirion-exits"); tail -n +2 "$D/tirion-exits" > "$D/tirion-exits.tmp"; mv "$D/tirion-exits.tmp" "$D/tirion-exits"
fi
model=claude-sonnet-5-5; [ -f "$D/tirion-model" ] && model=$(cat "$D/tirion-model")
if [ "$code" = "0" ]; then
  [ -f "$D/tirion-edit" ] && cp "$D/tirion-edit" "$cd_dir/fix.txt"
  [ -f "$D/tirion-commit" ] && git -C "$cd_dir" add -A && git -C "$cd_dir" -c user.name=t -c user.email=t@example.invalid commit -q -m own
  printf '{"schema_version":1,"session_id":"%s","outcome":{"status":"completed"},"configured_model":"claude-sonnet-5-5","effective_model":"%s","usage":{"turn":{"input_tokens":120,"output_tokens":30}}}' "$sid" "$model" > "$out"
elif [ "$code" = "143" ] || [ "$code" = "130" ]; then
  printf '{"schema_version":1,"session_id":"%s","outcome":{"status":"cancelled"}}' "$sid" > "$out"
fi
exit "$code"
`;

const FAKE_GH = (dir: string) => `#!/bin/sh
D='${dir}'
[ -f "$D/gh-fail" ] && { echo "gh: boom" >&2; exit 1; }
echo "$*" >> "$D/gh-calls"
if [ "$1 $2" = "pr list" ]; then
  if [ -f "$D/pr" ]; then echo '[{"number":7,"url":"https://github.com/o/r/pull/7"}]'; else echo '[]'; fi
  exit 0
fi
if [ "$1 $2" = "pr create" ]; then
  cat > "$D/pr-body"
  [ -f "$D/gh-create-fail" ] && { echo "gh: create failed" >&2; exit 1; }
  touch "$D/pr"
  echo "https://github.com/o/r/pull/42"
  exit 0
fi
exit 2
`;

/** Absolute path of `git`, found once so test helpers never execute a bare PATH-resolved name. */
const GIT_BIN =
  (process.env['PATH'] ?? '')
    .split(':')
    .map((dir) => join(dir, 'git'))
    .find((candidate) => dir_has(candidate)) ?? 'git';

function dir_has(candidate: string): boolean {
  return candidate.startsWith('/') && existsSync(candidate);
}

export const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid'];

export function git(dir: string, ...args: string[]): string {
  return execFileSync(GIT_BIN, ['-C', dir, ...GIT_ID, ...args], { encoding: 'utf8' }).trim();
}

export interface Kit {
  root: string;
  repo: string;
  fakeDir: string;
  env: NodeJS.ProcessEnv;
  setExits(...codes: number[]): void;
  flag(name: string, value?: string): void;
  calls(): string[];
  prompt(n: number): string;
  ghCalls(): string;
  prBody(): string;
}

export function makeKit(): Kit {
  const root = mkdtempSync(join(tmpdir(), 'nc-fixer-test-'));
  const repo = join(root, 'repo');
  const origin = join(root, 'origin.git');
  const bin = join(root, 'bin');
  const fakeDir = join(root, 'fake');
  for (const d of [repo, bin, fakeDir]) mkdirSync(d, { recursive: true });
  execFileSync(GIT_BIN, ['init', '-q', '--bare', origin]);
  git(repo, 'init', '-q', '-b', 'master');
  writeFileSync(join(repo, 'a.py'), 'def f():\n    return 1\n');
  git(repo, 'add', 'a.py');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'master');
  for (const [name, text] of [
    ['tirion', FAKE_TIRION(fakeDir)],
    ['gh', FAKE_GH(fakeDir)],
  ] as const) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  const read = (name: string) =>
    existsSync(join(fakeDir, name)) ? readFileSync(join(fakeDir, name), 'utf8') : '';
  return {
    root,
    repo,
    fakeDir,
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOME: root, FIX_MAX_REQUESTS: '9' },
    setExits: (...codes) => writeFileSync(join(fakeDir, 'tirion-exits'), codes.join('\n') + '\n'),
    flag: (name, value = '1') => writeFileSync(join(fakeDir, name), value),
    calls: () => read('tirion-calls').split('\n').filter(Boolean),
    prompt: (n) => read(`prompt-${n}`),
    ghCalls: () => read('gh-calls'),
    prBody: () => read('pr-body'),
  };
}

export const CASE: Case = {
  id: 'AZ-0001',
  sonarIssueKey: 'AZ123',
  rule: 'python:S4790',
  severity: 'HIGH',
  file: 'src/a.py',
  line: 3,
  message: 'Make sure this hash is safe.',
  tags: ['security'],
  status: 'in_progress',
};

export const RULING: Ruling = {
  caseId: 'AZ-0001',
  verdict: 'EXPLOITABLE',
  pattern: 'weak-hash-security',
  confidence: 0.9,
  reasoning: 'The digest guards a login token.',
  citedPrecedents: ['P-1'],
};

export function memoryCheckpoint(
  initial: FixerProgress = {},
): FixerCheckpoint & { value: FixerProgress } {
  const cp = {
    value: { ...initial },
    load: async () => ({ ...cp.value }),
    save: async (patch: FixerProgress) => {
      cp.value = { ...cp.value, ...patch };
    },
  };
  return cp;
}

export function collectEvents(): { events: FixerEvent[]; onEvent: (e: FixerEvent) => void } {
  const events: FixerEvent[] = [];
  return { events, onEvent: (e) => void events.push(e) };
}

export function baseDeps(kit: Kit, extra: Partial<FixerDeps> = {}): FixerDeps {
  return {
    repoDir: kit.repo,
    env: kit.env,
    checkpoint: memoryCheckpoint(),
    tirionEnv: {},
    ...extra,
  };
}
