/** How the lines of a page join into running text, for search and for quoted passages. */

/** Scripts that wrap between any two characters and do not write spaces. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HYPHENATED = /[\p{L}\p{N}][-\u2010\u2011\u00ad]$/u;
const WORD_START = /^[\p{L}\p{N}]/u;

/**
 * - `space`: an ordinary line break between words.
 * - `none`: the lines continue each other directly, as in Chinese.
 * - `hyphen`: the line ends in a hyphen that may belong to the word ("well-/known") or only
 *   to the line break ("docu-/ment"). The page does not say which.
 */
export type LineJoint = 'space' | 'none' | 'hyphen';

export function lineJoint(before: string, after: string): LineJoint {
  const [first = ''] = after;
  if (HYPHENATED.test(before) && WORD_START.test(first)) return 'hyphen';
  const last = [...before.slice(-2)].at(-1) ?? '';
  return UNSPACED.test(last) && UNSPACED.test(first) ? 'none' : 'space';
}

/** Joins lines into one, with single spaces. A hyphen at the end of a line is kept as printed. */
export function joinLines(lines: readonly string[]): string {
  return lines
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .reduce((text, line) => (text === '' ? line : text + (lineJoint(text, line) === 'space' ? ' ' : '') + line), '');
}
