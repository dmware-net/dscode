/**
 * Tests for l10n.t
 */

import { l10n } from '../api/common';

describe('l10n.t', () => {
  it('formats positional arguments', () => {
    expect(l10n.t('a {0} {1}', 'x', 'y')).toBe('a x y');
  });

  it('formats a record argument', () => {
    expect(l10n.t('hi {name}', { name: 'z' })).toBe('hi z');
  });

  it('accepts the options form with array args and ignores comment', () => {
    expect(l10n.t({ message: 'n={0}', args: [3], comment: 'c' })).toBe('n=3');
  });

  it('accepts the options form with record args', () => {
    expect(l10n.t({ message: 'k={k}', args: { k: 1 } })).toBe('k=1');
  });

  it('leaves a missing placeholder unchanged', () => {
    expect(l10n.t('a {0} {2}', 'x', 'y')).toBe('a x {2}');
  });
});
