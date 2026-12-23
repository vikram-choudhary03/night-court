/**
 * Plain-English names for the SonarQube rules the court meets most, so a reader sees
 * "Weak hash (MD5/SHA-1)" instead of "python:S4790". Unknown rules fall back to their key.
 */
const RULE_TITLES: Readonly<Record<string, string>> = {
  'python:S4790': 'Weak hash (MD5/SHA-1)',
  'python:S2245': 'Predictable random numbers',
  'python:S5332': 'Unencrypted http:// link',
  'python:S5547': 'Weak cipher',
  'python:S4423': 'Weak TLS/SSL protocol',
  'python:S6418': 'Hard-coded API key',
  'pythonsecurity:S8707': 'Path traversal from input',
  'secrets:S6334': 'Leaked Google API key',
  'githubactions:S8541': 'CI install runs package scripts',
  'githubactions:S8544': 'CI dependencies not locked',
  'githubactions:S6506': 'CI download may drop HTTPS',
};

export function ruleTitle(rule: string): string {
  return RULE_TITLES[rule] ?? rule;
}

/** Whether the rule has a plain-English name (otherwise {@link ruleTitle} returns the key). */
export function hasRuleTitle(rule: string): boolean {
  return rule in RULE_TITLES;
}
