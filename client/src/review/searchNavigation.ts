import type { SearchMatch } from '../pdf/search';

export type Direction = 'next' | 'previous';

/**
 * The first match to show for a new search: the one closest after the start of the page being
 * read. While the document is still being searched, null means that none has turned up yet.
 */
export function firstMatchFrom(matches: readonly SearchMatch[], pageIndex: number, isComplete: boolean): number | null {
  const index = matches.findIndex((match) => match.pageIndex >= pageIndex);
  if (index >= 0) return index;
  return isComplete && matches.length > 0 ? 0 : null;
}

/**
 * The match to go to from the current one, starting over at the end of the document. After the
 * reader has turned to another page, the search continues from there.
 */
export function stepMatch(
  matches: readonly SearchMatch[],
  activeIndex: number | null,
  pageIndex: number,
  direction: Direction,
): number | null {
  if (matches.length === 0) return null;
  const isActiveInView = activeIndex !== null && matches[activeIndex]?.pageIndex === pageIndex;
  if (direction === 'next') {
    if (isActiveInView) return (activeIndex + 1) % matches.length;
    return firstMatchFrom(matches, pageIndex, true);
  }
  if (isActiveInView) return (activeIndex - 1 + matches.length) % matches.length;
  const index = matches.findLastIndex((match) => match.pageIndex <= pageIndex);
  return index >= 0 ? index : matches.length - 1;
}
