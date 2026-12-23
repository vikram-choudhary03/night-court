/**
 * Read-only access to the target repository, confined to its root. Everything it returns is untrusted
 * data: callers must never treat file contents as instructions.
 */
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { nodeExec, pickEnv, type Exec } from '../fixer/exec.js';

export const MAX_READ_LINES = 200;
export const MAX_OUTPUT_CHARS = 12_000;
export const MAX_MATCHES = 50;
const MAX_LINE_CHARS = 400;
const MAX_FILE_BYTES = 2_000_000;
const MAX_FILES = 20_000;
const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
]);

export class RepoAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepoAccessError';
  }
}

// Type aliases, not interfaces: tool results must be assignable to Omega's JSON object type.
export type LineRange = {
  readonly startLine: number;
  readonly endLine: number;
};

export type FileSlice = LineRange & {
  readonly file: string;
  /** The exact lines `startLine..endLine`, without line numbers. */
  readonly snippet: string;
};

export type SearchMatch = {
  readonly file: string;
  readonly line: number;
  readonly text: string;
};

export type SearchResult = {
  readonly matches: SearchMatch[];
  /** True when a cap stopped the search before the whole repository was read. */
  readonly truncated: boolean;
};

export interface RepoReader {
  readFile(path: string, range?: Partial<LineRange>): Promise<FileSlice>;
  /** A whole file, for code that parses it. Confined like `readFile`; never sent to a model as is. */
  readText(path: string): Promise<string>;
  /** Literal (not regex) substring search. */
  search(pattern: string): Promise<SearchResult>;
  gitBlame(path: string, line: number): Promise<string>;
  /** Lines that call `symbol(...)`, excluding its definitions. */
  listCallers(symbol: string): Promise<SearchResult>;
}

const SECRET_DIRS: ReadonlySet<string> = new Set(['.aws', '.ssh', '.gnupg']);
const SECRET_NAMES: ReadonlySet<string> = new Set([
  '.env',
  '.envrc',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
]);
const SECRET_PREFIXES = ['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa'];
const SECRET_SUFFIXES = ['.env', '.pem', '.key', '.p12', '.pfx'];

/** Files that commonly hold credentials are never read, so they cannot reach a prompt or transcript. */
export function isSecretPath(path: string): boolean {
  const lower = path.toLowerCase();
  const name = basename(lower);
  return (
    lower.split('/').some((part) => SECRET_DIRS.has(part)) ||
    SECRET_NAMES.has(name) ||
    name.startsWith('.env.') ||
    SECRET_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    SECRET_SUFFIXES.some((suffix) => name.endsWith(suffix))
  );
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isWordChar(char: string | undefined): boolean {
  if (char === undefined) return false;
  const lower = char.toLowerCase();
  return char === '_' || lower !== char.toUpperCase() || (char >= '0' && char <= '9');
}

export function isIdentifier(symbol: string): boolean {
  if (symbol === '' || symbol.length > 100) return false;
  const first = symbol.charAt(0);
  if (first >= '0' && first <= '9') return false;
  return [...symbol].every(isWordChar);
}

const DEFINITION_KEYWORDS = ['def', 'function', 'class'];

/** True when `text` calls `symbol(` somewhere other than at its definition. */
export function callsSymbol(text: string, symbol: string): boolean {
  const needle = `${symbol}(`;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    if (isWordChar(text[at - 1])) continue;
    const before = text.slice(0, at).trimEnd();
    if (!DEFINITION_KEYWORDS.some((keyword) => before.endsWith(keyword))) return true;
  }
  return false;
}

export interface RepoReaderOptions {
  /** Runs git; injectable for tests. */
  readonly exec?: Exec;
}

export function createRepoReader(rootDir: string, options: RepoReaderOptions = {}): RepoReader {
  const exec = options.exec ?? nodeExec;

  /** Resolves a repo-relative path, following symlinks, and refuses anything outside the root. */
  async function confine(path: string): Promise<{ root: string; full: string; file: string }> {
    if (path === '' || path.includes('\0') || isAbsolute(path)) {
      throw new RepoAccessError('path must be a non-empty path relative to the repository root');
    }
    const root = await realpath(rootDir);
    const wanted = resolve(root, path);
    if (!isInside(root, wanted)) throw new RepoAccessError(`path escapes the repository: ${path}`);
    let full: string;
    try {
      full = await realpath(wanted);
    } catch {
      throw new RepoAccessError(`file not found: ${path}`);
    }
    if (!isInside(root, full)) throw new RepoAccessError(`path escapes the repository: ${path}`);
    const file = relative(root, full).split(sep).join('/');
    if (file.split('/').includes('.git') || isSecretPath(file) || isSecretPath(path)) {
      throw new RepoAccessError(`path is not readable: ${path}`);
    }
    return { root, full, file };
  }

  async function readLines(full: string): Promise<string[] | undefined> {
    const info = await stat(full);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    const content = await readFile(full, 'utf8');
    if (content.includes('\0')) return undefined;
    const lines = content.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  }

  async function read(path: string, range: Partial<LineRange> = {}): Promise<FileSlice> {
    const { full, file } = await confine(path);
    const lines = await readLines(full);
    if (lines === undefined) throw new RepoAccessError(`not a readable text file: ${path}`);
    const startLine = Math.max(1, Math.trunc(range.startLine ?? 1));
    if (startLine > lines.length) {
      throw new RepoAccessError(`${path} has ${lines.length} lines, none at ${startLine}`);
    }
    const wantedEnd = Math.max(startLine, Math.trunc(range.endLine ?? lines.length));
    const lastLine = Math.min(wantedEnd, lines.length, startLine + MAX_READ_LINES - 1);
    const kept: string[] = [];
    let size = 0;
    for (const line of lines.slice(startLine - 1, lastLine)) {
      size += line.length + 1;
      if (size > MAX_OUTPUT_CHARS && kept.length > 0) break;
      kept.push(line.slice(0, MAX_OUTPUT_CHARS));
    }
    return { file, startLine, endLine: startLine + kept.length - 1, snippet: kept.join('\n') };
  }

  /** Regular files under the root; symlinks are never followed. */
  async function* walk(root: string, dir: string): AsyncGenerator<string> {
    const entries = await readdir(join(root, dir), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) yield* walk(root, path);
      } else if (entry.isFile() && !isSecretPath(path)) {
        yield path;
      }
    }
  }

  async function scan(matches: (line: string) => boolean): Promise<SearchResult> {
    const root = await realpath(rootDir);
    const found: SearchMatch[] = [];
    let files = 0;
    for await (const file of walk(root, '')) {
      files += 1;
      if (files > MAX_FILES) return { matches: found, truncated: true };
      const lines = (await readLines(join(root, file))) ?? [];
      for (const [index, text] of lines.entries()) {
        if (!matches(text)) continue;
        if (found.length === MAX_MATCHES) return { matches: found, truncated: true };
        found.push({ file, line: index + 1, text: text.trim().slice(0, MAX_LINE_CHARS) });
      }
    }
    return { matches: found, truncated: false };
  }

  return {
    readFile: read,

    async readText(path) {
      const { full } = await confine(path);
      const lines = await readLines(full);
      if (lines === undefined) throw new RepoAccessError(`not a readable text file: ${path}`);
      return lines.join('\n');
    },

    async search(pattern) {
      if (pattern.trim() === '') throw new RepoAccessError('search pattern must not be empty');
      return scan((line) => line.includes(pattern));
    },

    async listCallers(symbol) {
      if (!isIdentifier(symbol)) throw new RepoAccessError('symbol must be a plain identifier');
      return scan((line) => callsSymbol(line, symbol));
    },

    async gitBlame(path, line) {
      if (!Number.isInteger(line) || line < 1) throw new RepoAccessError('line must be positive');
      const { root, file } = await confine(path);
      // The repository is untrusted: switch off every config hook that could run a command.
      const result = await exec(
        'git',
        [
          '-C',
          root,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=/dev/null',
          'blame',
          '--no-textconv',
          '-L',
          `${line},${line}`,
          '--',
          file,
        ],
        {
          env: pickEnv(process.env, ['PATH'], {
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_OPTIONAL_LOCKS: '0',
          }),
          timeoutMs: 30_000,
        },
      );
      if (result.code !== 0) throw new RepoAccessError(`git blame failed for ${path}:${line}`);
      return result.stdout.trim().slice(0, MAX_OUTPUT_CHARS);
    },
  };
}
