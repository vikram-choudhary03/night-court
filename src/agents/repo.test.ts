import { execFileSync } from 'node:child_process';
import { rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  callsSymbol,
  createRepoReader,
  isIdentifier,
  isSecretPath,
  MAX_MATCHES,
  MAX_READ_LINES,
} from './repo.js';
import { CACHE_PY, tempRepo } from './testkit.js';
import { createRepoTools, TOOL_NAMES } from './tools.js';

let root: string;
let outside: string;

beforeAll(async () => {
  outside = await tempRepo({ 'secret.txt': 'outside-only cache_key(x)' });
  root = await tempRepo({
    'src/cache.py': CACHE_PY,
    'big.txt': Array.from({ length: 500 }, (_, i) => `needle ${i}`).join('\n'),
    'wide.txt': `${'x'.repeat(20_000)}\nsecond`,
    'bin.dat': 'a\0b',
    '.env': 'TOKEN=cache_key(1)',
    'node_modules/x.js': 'cache_key(2)',
  });
  await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'));
  await symlink(outside, join(root, 'linkdir'));
  await symlink(join(root, '.env'), join(root, 'innocent.txt'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('confinement', () => {
  it.each([
    '../secret.txt',
    'src/../../etc/passwd',
    '/etc/passwd',
    '',
    'link.txt',
    'linkdir/secret.txt',
    '.env',
    'innocent.txt',
    '.',
  ])('refuses %j', async (path) => {
    await expect(createRepoReader(root).readFile(path)).rejects.toThrow();
  });

  it('never searches through symlinks, secrets or dependencies', async () => {
    const found = await createRepoReader(root).search('cache_key(');
    expect([...new Set(found.matches.map((m) => m.file))]).toEqual(['src/cache.py']);
  });
});

describe('isSecretPath', () => {
  it.each([
    '.env',
    '.envrc',
    'config/prod.env',
    '.git-credentials',
    'deploy/id_rsa',
    'id_ed25519.pub',
    '.aws/credentials',
    'home/.ssh/config',
    'certs/client.p12',
    'certs/client.PFX',
  ])('refuses %s', (path) => {
    expect(isSecretPath(path)).toBe(true);
  });

  it.each(['src/cache.py', 'docs/environment.md', 'src/keys.py'])('allows %s', (path) => {
    expect(isSecretPath(path)).toBe(false);
  });
});

describe('reading', () => {
  it('returns the exact range and caps the output', async () => {
    const repo = createRepoReader(root);
    expect(await repo.readFile('src/cache.py', { startLine: 3, endLine: 4 })).toMatchObject({
      startLine: 3,
      endLine: 4,
      snippet: 'def cache_key(url):\n    return hashlib.md5(url.encode()).hexdigest()',
    });
    expect((await repo.readFile('big.txt')).endLine).toBe(MAX_READ_LINES);
    expect((await repo.readFile('wide.txt')).endLine).toBe(1);
    await expect(repo.readFile('src/cache.py', { startLine: 99 })).rejects.toThrow('none at 99');
    await expect(repo.readFile('bin.dat')).rejects.toThrow('readable text');
    await expect(repo.readFile('src')).rejects.toThrow('readable text');
    await expect(repo.readFile('nope.py')).rejects.toThrow('not found');
  });

  it('caps matches and lists callers without definitions', async () => {
    const repo = createRepoReader(root);
    const many = await repo.search('needle');
    expect(many).toMatchObject({ truncated: true });
    expect(many.matches).toHaveLength(MAX_MATCHES);
    const callers = await repo.listCallers('cache_key');
    expect(callers.matches.map((m) => m.line)).toEqual([7]);
    await expect(repo.search('  ')).rejects.toThrow('empty');
    await expect(repo.listCallers('a.*b')).rejects.toThrow('identifier');
  });

  it('matches whole names only', () => {
    expect(callsSymbol('x = my_cache_key(1)', 'cache_key')).toBe(false);
    expect(callsSymbol('class Foo(Bar):', 'Foo')).toBe(false);
    expect(callsSymbol('  self.cache_key(1)', 'cache_key')).toBe(true);
    expect(isIdentifier('1abc')).toBe(false);
  });
});

describe('gitBlame', () => {
  it('blames a committed line', async () => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@e.invalid', ...args],
        {
          env,
        },
      );
    git('init', '-q');
    git('add', 'src/cache.py');
    git('commit', '-qm', 'add cache');
    await writeFile(join(root, 'untracked.py'), 'x = 1\n');
    const repo = createRepoReader(root);
    expect(await repo.gitBlame('src/cache.py', 4)).toContain('hashlib.md5');
    await expect(repo.gitBlame('untracked.py', 1)).rejects.toThrow('git blame failed');
    await expect(repo.gitBlame('src/cache.py', 0)).rejects.toThrow('positive');
    await expect(repo.gitBlame('.git/config', 1)).rejects.toThrow('not readable');
  });

  it('passes an argument array with config hooks off', async () => {
    const calls: string[][] = [];
    const repo = createRepoReader(root, {
      exec: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { code: 0, signal: null, stdout: 'ok\n', stderr: '' };
      },
    });
    expect(await repo.gitBlame('src/cache.py', 1)).toBe('ok');
    expect(calls[0]).toEqual(
      expect.arrayContaining(['core.fsmonitor=false', '--no-textconv', '--']),
    );
  });
});

describe('tools', () => {
  const context = {} as never;

  it('returns data, and refusals as errors without host paths', async () => {
    const tools = createRepoTools(createRepoReader(root));
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    const [read, search, blame, callers] = tools;
    expect(
      await read?.execute({ path: 'src/cache.py', startLine: 1, endLine: 1 }, context),
    ).toEqual({
      file: 'src/cache.py',
      startLine: 1,
      endLine: 1,
      snippet: 'import hashlib',
    });
    expect(await search?.execute({ pattern: 'hashlib' }, context)).toHaveProperty('matches');
    expect(await callers?.execute({ symbol: 'fetch' }, context)).toHaveProperty('matches');
    expect(await blame?.execute({ path: '../x', line: 1 }, context)).toEqual({
      error: 'path escapes the repository: ../x',
    });
  });

  it('hides unexpected failures', async () => {
    const [read] = createRepoTools(createRepoReader(join(root, 'missing-root')));
    expect(await read?.execute({ path: 'a' }, context)).toEqual({ error: 'the tool failed' });
  });
});
