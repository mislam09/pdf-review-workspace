import { describe, expect, it } from 'vitest';
import { findStateImbalance } from '../../src/export/graphicsState';

const measure = (content: string) =>
  findStateImbalance(Uint8Array.from(content, (character) => character.charCodeAt(0)));

describe('findStateImbalance', () => {
  it.each([
    ['nothing', '', 0, 0],
    ['balanced content', 'q 1 0 0 1 5 5 cm Q q Q', 0, 0],
    ['a save that is never restored', 'q 2 0 0 2 0 0 cm', 0, 1],
    ['a surplus restore', 'Q 2 0 0 2 0 0 cm', 1, 0],
    ['a restore before its save', 'Q q', 1, 1],
    ['nested surplus', 'q q Q Q Q Q q q q', 2, 3],
  ])('measures %s', (_, content, missingSaves, missingRestores) => {
    expect(measure(content)).toEqual({ missingSaves, missingRestores });
  });

  it.each([
    ['strings', String.raw`(q q \( q (nested q) q) Tj`],
    ['strings with an escaped backslash', String.raw`(q\\) Tj`],
    ['hexadecimal strings', '<71 71> Tj'],
    ['comments', '% q q\n1 w'],
    ['names', '/q gs /Q1 Do'],
    ['longer operators and tags', '/Tag <</Q /q>> BDC EMC'],
    ['inline images', 'BI /W 2 /H 2 /BPC 8 /CS /G ID q q EI\u0080 q Q q\nEI\n1 w'],
  ])('ignores letters inside %s', (_, content) => {
    expect(measure(content)).toEqual({ missingSaves: 0, missingRestores: 0 });
  });

  it('keeps counting after an inline image and next to delimiters', () => {
    expect(measure('BI /W 1 /H 1 ID \u0000\u0001\nEI q[1 2]0 d(x)Tj q')).toEqual({ missingSaves: 0, missingRestores: 2 });
  });
});
