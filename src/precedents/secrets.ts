/**
 * Strips anything token-like from free text before it is written to precedent memory.
 *
 * Two passes, both linear (no nested quantifiers, so no regex backtracking):
 *   1. `password=...` style assignments: the value is replaced, the key kept.
 *   2. Whitespace/punctuation-delimited tokens: known credential shapes and long random-looking strings.
 */
export const REDACTED = '[REDACTED]';

const ASSIGNMENT =
  /(password|passwd|pwd|secret|api[_-]?key|token)(["']?\s{0,3}[=:]\s{0,3})(["']?)([^\s"']{1,200})/gi;
const TOKEN = /[^\s"'`,;()<>[\]{}=:@&?|]{8,}/g;

const GITHUB_PREFIXES = ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_'];
/** SonarQube user, project-analysis and global-analysis tokens. */
const SONAR_PREFIXES = ['squ_', 'sqp_', 'sqa_'];
/** Webhook URLs are credentials by themselves. */
const WEBHOOK_PATHS = [
  'hooks.slack.com/services/',
  'discord.com/api/webhooks/',
  'discordapp.com/api/webhooks/',
];
const AWS_PREFIXES = ['AKIA', 'ASIA', 'AGPA', 'AIDA', 'AROA'];
const HEX = new Set('0123456789abcdefABCDEF');
const B64 = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=_-');
const MIN_HEX = 32;
const MIN_B64 = 40;

function allIn(text: string, alphabet: ReadonlySet<string>): boolean {
  for (const ch of text) if (!alphabet.has(ch)) return false;
  return true;
}

function isUpperAlnum(text: string): boolean {
  for (const ch of text) if (!((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9'))) return false;
  return true;
}

/** True when the string mixes lower case, upper case and digits (a random-looking secret, not a path). */
function looksRandom(text: string): boolean {
  let lower = false;
  let upper = false;
  let digit = false;
  for (const ch of text) {
    if (ch >= 'a' && ch <= 'z') lower = true;
    else if (ch >= 'A' && ch <= 'Z') upper = true;
    else if (ch >= '0' && ch <= '9') digit = true;
  }
  return lower && upper && digit;
}

function isJwt(token: string): boolean {
  if (!token.startsWith('eyJ')) return false;
  const parts = token.split('.');
  return parts.length === 3 && parts.every((part) => part.length > 0 && allIn(part, B64));
}

/** True when a single delimiter-free token has the shape of a credential. */
export function isSecretToken(token: string): boolean {
  const prefixes = [...GITHUB_PREFIXES, ...SONAR_PREFIXES];
  if (prefixes.some((p) => token.startsWith(p) && token.length >= p.length + 10)) return true;
  if (WEBHOOK_PATHS.some((path) => token.includes(path))) return true;
  if (token.startsWith('sk-') && token.length >= 23) return true;
  if (AWS_PREFIXES.some((p) => token.startsWith(p)) && token.length === 20 && isUpperAlnum(token)) {
    return true;
  }
  if (isJwt(token)) return true;
  if (token.length >= MIN_HEX && allIn(token, HEX)) return true;
  return token.length >= MIN_B64 && allIn(token, B64) && looksRandom(token);
}

/** Sentence punctuation stuck to the end of a token must not hide its shape. */
function trimDots(token: string): string {
  let end = token.length;
  while (end > 0 && token[end - 1] === '.') end -= 1;
  return token.slice(0, end);
}

export function stripSecrets(text: string): string {
  const assigned = text.replace(
    ASSIGNMENT,
    (_m, key: string, sep: string, quote: string) => `${key}${sep}${quote}${REDACTED}`,
  );
  return assigned.replace(TOKEN, (token) => {
    const core = trimDots(token);
    return isSecretToken(core) ? REDACTED + token.slice(core.length) : token;
  });
}
