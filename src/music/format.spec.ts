import { formatDuration, truncate } from './format.js';

describe('formatDuration', () => {
  it.each([
    [0, 'ao vivo'],
    [19, '0:19'],
    [212, '3:32'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
  ])('formats %s seconds as %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});

describe('truncate', () => {
  it('keeps short text', () => {
    expect(truncate('abc', 5)).toBe('abc');
  });

  it('cuts long text with an ellipsis within the limit', () => {
    expect(truncate('abcdefgh', 5)).toBe('abcd…');
  });
});
