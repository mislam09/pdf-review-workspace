import { describe, expect, it } from 'vitest';
import type { SearchMatch } from '../../src/pdf/search';
import { parsePageNumber } from '../../src/review/pageNumber';
import { firstMatchFrom, stepMatch } from '../../src/review/searchNavigation';

describe('parsePageNumber', () => {
  it('moves numbers outside the document to the nearest page', () => {
    expect(['7', ' 12 ', '0', '-3', '99', '3.7'].map((text) => parsePageNumber(text, 12))).toEqual([7, 12, 1, 1, 12, 3]);
  });

  it('rejects what is not a number', () => {
    expect(['', 'abc', '4a', '1 2'].map((text) => parsePageNumber(text, 12))).toEqual([null, null, null, null]);
  });
});

const matchesOn = (...pages: number[]): SearchMatch[] =>
  pages.map((pageIndex, index) => ({ pageIndex, matchIndex: pages.slice(0, index).filter((page) => page === pageIndex).length, ranges: [] }));

describe('search navigation', () => {
  it('starts at the page being read and at the beginning only when nothing follows', () => {
    const matches = matchesOn(0, 2, 5);
    expect(firstMatchFrom(matches, 1, false)).toBe(1);
    expect(firstMatchFrom(matches, 6, false)).toBeNull();
    expect(firstMatchFrom(matches, 6, true)).toBe(0);
    expect(firstMatchFrom([], 0, true)).toBeNull();
  });

  it('steps through the matches and starts over at either end', () => {
    const matches = matchesOn(0, 0, 3);
    expect(stepMatch(matches, 0, 0, 'next')).toBe(1);
    expect(stepMatch(matches, 2, 3, 'next')).toBe(0);
    expect(stepMatch(matches, 0, 0, 'previous')).toBe(2);
  });

  it('continues from the page the reader has turned to', () => {
    const matches = matchesOn(0, 4, 8);
    expect(stepMatch(matches, 0, 6, 'next')).toBe(2);
    expect(stepMatch(matches, 0, 6, 'previous')).toBe(1);
    expect(stepMatch(matches, 1, 0, 'previous')).toBe(0);
  });
});
