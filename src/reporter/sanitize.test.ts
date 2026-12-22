import { describe, expect, it } from 'vitest';
import { clean, oneLine, REDACTED } from './sanitize.js';

// Built at run time so that no file holds anything that looks like a credential.
const fill = (prefix: string, char: string, n: number) => prefix + char.repeat(n);

describe('clean', () => {
  it.each([
    fill('ghp' + '_', 'a', 36),
    fill('github' + '_pat_', 'b', 30),
    fill('sk' + '-', 'c', 30),
    fill('sqp' + '_', 'd', 40),
    fill('AK' + 'IA', 'E', 16),
    fill('xox' + 'b-', '1', 20),
    ['eyJ' + 'a'.repeat(10), 'b'.repeat(12), 'c'.repeat(12)].join('.'),
    'Ab1'.repeat(14),
  ])('removes a token-like string (%#)', (token) => {
    expect(clean(`before ${token} after`)).toBe(`before ${REDACTED} after`);
  });

  it('removes a private key block, even a truncated one', () => {
    const header = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
    expect(clean(`x ${header}\nMIIabc`)).toBe(`x ${REDACTED}`);
  });

  it('keeps the label of a labelled secret and drops the value', () => {
    const value = 'v'.repeat(12);
    expect(clean(`password = "${value}"`)).toBe(`password = "${REDACTED}"`);
    expect(clean(`API_KEY=${value}`)).toBe(`API_KEY=${REDACTED}`);
    expect(clean(`Authorization: Bearer ${value}${value}`)).toContain(`Bearer ${REDACTED}`);
    expect(clean(`https://bob:${value}@example.com/x`)).toBe(`https://${REDACTED}@example.com/x`);
  });

  it('leaves ordinary code and commit SHAs alone', () => {
    const code = `token = secrets.token_hex(16)  # uses: actions/checkout@${'3d'.repeat(20)}`;
    expect(clean(code)).toBe(code);
  });

  it('strips control and bidirectional override characters but keeps layout', () => {
    expect(clean('a\u202Eb\u0000c\n\td')).toBe('abc\n\td');
  });
});

describe('clean: review regressions', () => {
  // Built at runtime so that no file holds anything shaped like a credential.
  const value = ['hunter', '2', 'hunter', '2'].join('');

  it.each([
    ['unquoted YAML', `password: ${value}`],
    ['lower-case env', `api_key=${value}`],
    ['spaced assignment', `SECRET_KEY = ${value}`],
    ['byte string', `token = b"${value}"`],
    ['database URL', `postgres://bob:${value}@db.example.com/x`],
  ])('redacts %s', (_label, text) => {
    expect(clean(text)).not.toContain(value);
  });

  it('keeps a real court run id', () => {
    const runId = 'court-20261222T163000123Z-0a1b2c';
    expect(clean(`run ${runId}`)).toBe(`run ${runId}`);
  });

  it('stays fast on a large hostile run', () => {
    const started = performance.now();
    clean('-eyJ'.repeat(64_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('redacts a quoted secret that straddles the length limit', () => {
    const text = `${' '.repeat(7_985)}password = "${value}"`;
    expect(clean(text)).not.toContain('hunter');
  });

  it.each(['token = read_token_v2()', 'secret = settings.secret'])('keeps code: %s', (code) => {
    expect(clean(code)).toBe(code);
  });
});

describe('oneLine', () => {
  it('collapses whitespace and truncates', () => {
    expect(oneLine(' a\n\n b ')).toBe('a b');
    expect(oneLine('abcdefghij', 5)).toBe('abcd…');
  });
});
