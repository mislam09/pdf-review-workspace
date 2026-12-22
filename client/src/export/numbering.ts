interface Dated {
  readonly id: string;
  readonly createdAt: string;
}

interface Numberable extends Dated {
  readonly pageIndex: number;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Oldest first, with the ID settling ties so that the order never depends on the input's. */
export function compareByAge(a: Dated, b: Dated): number {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt) || compareText(a.id, b.id);
}

/** The order in which marks are numbered: by page, then age. */
export function compareMarks(a: Numberable, b: Numberable): number {
  return a.pageIndex - b.pageIndex || compareByAge(a, b);
}

/**
 * Numbers marks from 1. The sidebar, the page, the exported PDF and the comments report all
 * call this with the same visible marks, which is what makes their numbers agree.
 */
export function numberMarks(marks: readonly Numberable[]): Map<string, number> {
  return new Map([...marks].sort(compareMarks).map((mark, index) => [mark.id, index + 1]));
}
