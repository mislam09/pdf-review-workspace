import type { VisibleMark } from '../sync/project';

/** Compares plain data as it comes out of storage: values, arrays and objects without prototypes or cycles. */
export function isSameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && isSameValue(a[key as keyof typeof a], b[key as keyof typeof b]));
}

/**
 * Replaces marks that have not changed by the objects of the previous reading. Every reading
 * creates new objects for all marks; keeping the old ones lets React skip the threads and
 * page elements that show them, which is what keeps long discussions fast.
 */
export function keepUnchangedMarks(
  previous: readonly VisibleMark[],
  next: readonly VisibleMark[],
): readonly VisibleMark[] {
  const known = new Map(previous.map((mark) => [mark.id, mark]));
  const marks = next.map((mark) => {
    const before = known.get(mark.id);
    return before && isSameValue(before, mark) ? before : mark;
  });
  const isUnchanged = marks.length === previous.length && marks.every((mark, index) => mark === previous[index]);
  return isUnchanged ? previous : marks;
}
