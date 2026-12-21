import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, SPIKE_BRANCH } from './run-fix.js';

/**
 * A stand-in for `tirion` that mimics what the real 0.5.0.983 does in a `--prompt` run: it prints the
 * session line on stderr, writes the result file, and on SIGTERM writes a cancelled result and
 * exits 143. A `--resume` run completes at once.
 */
const FAKE_TIRION = `#!/bin/sh
out=""; resume=""
while [ $# -gt 0 ]; do
  case "$1" in
    --result-file) out="$2"; shift ;;
    --resume) resume="$2"; shift ;;
  esac
  shift
done
cat >/dev/null
echo "tirion: session sess_abcd1234" >&2
write() {
  printf '{"schema_version":1,"session_id":"sess_abcd1234","outcome":{"status":"%s"},"exit_classification":"%s"}' "$1" "$2" > "$out"
}
if [ -n "$resume" ]; then write completed success; exit 0; fi
trap 'write cancelled cancelled; exit 143' TERM
sleep 1 &
wait $!
write completed success
`;

const GIT_ID = ['-c', 'user.name=spike-test', '-c', 'user.email=spike-test@example.invalid'];

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...GIT_ID, ...args], { encoding: 'utf8' }).trim();
}

let root: string;
let repo: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nc-spike-tirion-'));
  repo = join(root, 'repo');
  const bin = join(root, 'bin');
  execFileSync('mkdir', ['-p', repo, bin]);
  writeFileSync(join(bin, 'tirion'), FAKE_TIRION);
  chmodSync(join(bin, 'tirion'), 0o755);
  git(repo, 'init', '-q', '-b', 'master');
  writeFileSync(join(repo, 'a.py'), 'def f():\n    return 1\n');
  git(repo, 'add', 'a.py');
  git(repo, 'commit', '-q', '-m', 'init');
  env = {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    HOME: root,
    TARGET_REPO_DIR: repo,
    SPIKE_OUT_DIR: join(root, 'out'),
  };
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('main', () => {
  it('requires TARGET_REPO_DIR', async () => {
    expect(await main([], {})).toBe(2);
  });

  it('does a full run on the spike branch and is safe to re-run', async () => {
    expect(await main([], env)).toBe(0);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(SPIKE_BRANCH);
    expect(await main([], env)).toBe(0);
    const runs = readdirSync(join(root, 'out'));
    expect(runs).toHaveLength(2);
    expect(readdirSync(join(root, 'out', runs[0] ?? ''))).toContain('first.json');
  });

  it('kills the first run and resumes the same session', async () => {
    expect(await main(['--kill-after=0.2'], env)).toBe(0);
    const logs = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes('class=killed'))).toBe(true);
    expect(logs.some((l) => l.includes('outcome.status=cancelled'))).toBe(true);
    expect(logs).toContain('-- resumed same session: true');
  });

  it('reuses an existing spike branch', async () => {
    git(repo, 'branch', SPIKE_BRANCH);
    expect(await main([], env)).toBe(0);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(SPIKE_BRANCH);
  });

  it('refuses to switch branches over uncommitted changes', async () => {
    writeFileSync(join(repo, 'a.py'), 'changed\n');
    await expect(main([], env)).rejects.toThrow(/uncommitted changes/);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('master');
  });
});
