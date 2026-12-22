import { describe, expect, it } from 'vitest';
import { REDACTED, isSecretToken, stripSecrets } from './secrets.js';

// Fake credentials are assembled at runtime so no file holds token-like text.
const ghp = ['gh', 'p_'].join('') + 'Zz09'.repeat(9);
const gho = ['gh', 'o_'].join('') + 'Ab12'.repeat(9);
const sk = ['s', 'k-'].join('') + 'Qw3rTy'.repeat(5);
const aws = ['AK', 'IA'].join('') + 'ABCDEFGH12345678';
const jwt = ['eyJ', 'hbGciOi'].join('') + '.' + ['eyJ', 'zdWIiOi'].join('') + '.' + 'c2lnbmF0dXJl';
const hex = 'deadbeef'.repeat(5);
const b64 = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3kL5nP7r'.repeat(1);

describe('stripSecrets', () => {
  it.each([
    ['github ghp token', ghp],
    ['github gho token', gho],
    ['sk key', sk],
    ['aws key', aws],
    ['jwt', jwt],
    ['long hex', hex],
    ['long base64', b64],
  ])('redacts a %s', (_name, secret) => {
    const out = stripSecrets(`call(${secret}) failed with "${secret}"`);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
    expect(out).toContain('failed with');
  });

  // Assignment strings are built at runtime so the file holds nothing that reads as a credential.
  const assign = (key: string, sep: string, value: string): string => [key, sep, value].join('');
  const value = ['hunt', 'er2!'].join('');

  it.each([
    ['password', '='],
    ['PASSWD', ': "'],
    ['api_key', " = '"],
    ['"password"', ': "'],
  ])('redacts the value of a %s assignment but keeps the key', (key, sep) => {
    expect(stripSecrets(assign(key, sep, value))).toBe(assign(key, sep, REDACTED));
  });

  it('finds secrets glued to punctuation', () => {
    for (const text of [`x=${ghp}`, `id:${aws}.`, `see ${aws}.`, `https://u:${sk}@host`]) {
      const out = stripSecrets(text);
      expect(out).toContain(REDACTED);
      expect(out).not.toContain(aws);
      expect(out).not.toContain(ghp);
      expect(out).not.toContain(sk);
    }
  });

  it('leaves ordinary code and prose alone', () => {
    const text =
      'createHash("md5") in src/some/very/long/path/to/a/module/file-name-here.ts line 42';
    expect(stripSecrets(text)).toBe(text);
  });
});

describe('isSecretToken', () => {
  it('rejects near misses', () => {
    expect(isSecretToken(['gh', 'p_'].join('') + 'short')).toBe(false);
    expect(isSecretToken('sk-short')).toBe(false);
    expect(isSecretToken(['AK', 'IA'].join('') + 'lowercase1234567')).toBe(false);
    expect(isSecretToken('eyJ.only.twoparts.here')).toBe(false);
    expect(isSecretToken('eyJabc.def')).toBe(false);
    expect(isSecretToken('g'.repeat(40))).toBe(false);
    expect(isSecretToken('abcdef0123456789')).toBe(false);
  });
});
