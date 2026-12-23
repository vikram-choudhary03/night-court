import { describe, expect, it } from 'vitest';
import { disclosureFor, parseDisclosures } from './disclosures';

describe('disclosureFor', () => {
  it('discloses the planted remote_auth helper from the committed data', () => {
    const note = disclosureFor('src/streamlink/utils/remote_auth.py');
    expect(note).toMatch(/^Planted on purpose/);
    expect(note).toContain('94cef01a');
    expect(disclosureFor('./src/streamlink/utils/remote_auth.py ')).toBe(note);
  });

  it('has nothing to say about other files', () => {
    expect(disclosureFor('src/streamlink/plugins/huya.py')).toBeNull();
    expect(disclosureFor(null)).toBeNull();
    expect(disclosureFor('constructor')).toBeNull();
  });
});

describe('parseDisclosures', () => {
  it('keeps only non-empty string notes', () => {
    expect(
      parseDisclosures({ '/a.py': ' note ', 'b.py': '', 'c.py': 3, ' ': 'x', 'd.py': 'ok' }),
    ).toEqual({ 'a.py': 'note', 'd.py': 'ok' });
  });

  it('ignores anything that is not an object of notes', () => {
    expect(parseDisclosures(null)).toEqual({});
    expect(parseDisclosures(['a'])).toEqual({});
    expect(parseDisclosures('a')).toEqual({});
  });

  it('looks notes up in a given table', () => {
    expect(disclosureFor('x.py', { 'x.py': 'mine' })).toBe('mine');
  });
});
