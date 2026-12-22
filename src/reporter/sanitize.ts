/**
 * Everything that reaches the report from a case, a model or a scanned repository is untrusted.
 * `clean` removes invisible control characters and anything that looks like a credential; HTML
 * escaping happens separately, at render time (see html.ts).
 */
export const REDACTED = '[redacted]';

/** Longest single text field kept; keeps one hostile string from bloating the site. */
const MAX_TEXT = 8_000;

const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_\w{16,}/g,
  /\bsk-[\w-]{16,}/g,
  /\bsq[pua]_[A-Fa-f0-9]{16,}/g,
  /\bAKIA[0-9A-Z]{16}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g,
];

/** Patterns whose first group (the label) is kept and the value replaced. */
const LABELLED_SECRETS: readonly RegExp[] = [
  /\b((?:Bearer|Basic) )[\w.~+/=-]{16,}/g,
  /(https?:\/\/)[^/\s:@]{1,100}:[^/\s@]{1,100}(?=@)/g,
  /((?:password|passwd|secret|token|api[_-]?key)[\w-]{0,40}["']?[ \t]{0,4}[:=][ \t]{0,4}["'])[^"'\n]{6,}(?=["'])/gi,
  /\b([A-Z0-9_]{0,40}(?:KEY|TOKEN|SECRET|PASSWORD)=)[^\s"']{8,}/g,
];

/** Long mixed-case alphanumeric runs: opaque keys. Lower-case hex (git SHAs) is left alone. */
const OPAQUE = /[\w+=-]{32,}/g;

function isOpaqueKey(run: string): boolean {
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

export function clean(text: string): string {
  let out = text.slice(0, MAX_TEXT).replace(INVISIBLE, '');
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  for (const pattern of LABELLED_SECRETS) out = out.replace(pattern, `$1${REDACTED}`);
  return out.replace(OPAQUE, (run) => (isOpaqueKey(run) ? REDACTED : run));
}

/** `clean`, collapsed to one line of at most `max` characters. */
export function oneLine(text: string, max = 200): string {
  const flat = clean(text).replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
