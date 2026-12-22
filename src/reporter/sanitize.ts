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
  // Bounded repeats: clean() sees untruncated text, and open ones are quadratic on runs of '-eyJ'.
  /\beyJ[\w-]{8,4096}\.[\w-]{8,4096}\.[\w-]+/g,
];

/** Patterns whose first group (the label) is kept and the value replaced. */
const LABELLED_SECRETS: readonly RegExp[] = [
  /\b((?:Bearer|Basic) )[\w.~+/=-]{16,}/g,
  /([a-z][a-z0-9+.-]{0,20}:\/\/)[^/\s:@]{0,100}:[^/\s@]{1,100}(?=@)/gi,
  /((?:password|passwd|secret|token|api[_-]?key)[\w-]{0,40}["']?[ \t]{0,4}[:=][ \t]{0,4}[bfru]{0,2}["'])[^"'\n]{6,}(?=["'])/gi,
  /\b([A-Z0-9_]{0,40}(?:KEY|TOKEN|SECRET|PASSWORD)=)[^\s"']{8,}/g,
];

/** Long mixed-case alphanumeric runs: opaque keys. Lower-case hex (git SHAs) is left alone. */
const OPAQUE = /[\w+=-]{32,}/g;

/** The court's own run ids (`court-<timestamp>-<hex>`) are long and mixed-case but not secret. */
const RUN_ID = /^court-\d{8}T\d{9}Z-[\da-f]{6}$/;

function isOpaqueKey(run: string): boolean {
  if (RUN_ID.test(run)) return false;
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

/** `password: value` without quotes (YAML, env files, logs). */
const UNQUOTED =
  /((?:password|passwd|pwd|secret|token|api[_-]?key)[\w-]{0,40}[ \t]{0,4}[:=][ \t]{0,4})([^\s"',;]{8,})/gi;

/** Keeps ordinary code such as `token = read_token()` or `secret = settings.secret`. */
function redactUnquoted(match: string, label: string, value: string): string {
  return /\d/.test(value) && !value.includes('(') ? `${label}${REDACTED}` : match;
}

export function clean(text: string): string {
  // Truncation comes last: cutting first can split a secret so that no pattern recognises it.
  let out = text.replace(INVISIBLE, '');
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  for (const pattern of LABELLED_SECRETS) out = out.replace(pattern, `$1${REDACTED}`);
  out = out.replace(UNQUOTED, redactUnquoted);
  out = out.replace(OPAQUE, (run) => (isOpaqueKey(run) ? REDACTED : run));
  return out.slice(0, MAX_TEXT);
}

/** `clean`, collapsed to one line of at most `max` characters. */
export function oneLine(text: string, max = 200): string {
  const flat = clean(text).replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
