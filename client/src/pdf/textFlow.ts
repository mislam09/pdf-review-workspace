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

/** The part of PDF.js's TextItem that decides about the order. */
export interface TextRun {
  readonly str: string;
  /** Direction of the text inside the run, whose characters are in reading order already. */
  readonly dir: string;
  readonly transform: readonly number[];
  /** Length of the run along its line. */
  readonly width: number;
  readonly hasEOL: boolean;
}

/** Smallest gap between two runs that stands for a space, relative to the font size. */
const MIN_SPACE = 0.15;

const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;

const countLetters = (runs: readonly TextRun[], isRightToLeft: boolean) =>
  runs.reduce((sum, { str, dir }) => sum + ((dir === 'rtl') === isRightToLeft ? str.replace(/\P{L}/gu, '').length : 0), 0);

const isMostlyRightToLeft = (runs: readonly TextRun[]) => countLetters(runs, true) > countLetters(runs, false);

/** Levels as in the Unicode bidirectional algorithm: odd ones run from right to left. */
function levelsOf(runs: readonly TextRun[], isRightToLeft: boolean): number[] {
  const kinds = runs.map(({ str, dir }) => (dir === 'rtl' ? 'R' : LETTER.test(str) ? 'L' : DIGIT.test(str) ? 'N' : null));
  /** Position of the nearest run on one side that is more than spaces and punctuation. */
  const neighbor = (index: number, step: 1 | -1) => {
    let at = index + step;
    while (kinds[at] === null) at += step;
    return at;
  };
  const levelOfWords = (index: number): number => {
    const kind = kinds[index];
    if (kind === 'R') return 1;
    if (isRightToLeft) return 2;
    // A number between right-to-left words belongs to them, but keeps its own direction.
    return kind === 'N' && kinds[neighbor(index, -1)] === 'R' && kinds[neighbor(index, 1)] === 'R' ? 2 : 0;
  };
  return kinds.map((kind, index) => {
    if (kind !== null) return levelOfWords(index);
    // Spaces and punctuation belong to the words around them if those belong together.
    const around = [neighbor(index, -1), neighbor(index, 1)];
    if (!around.every((at) => kinds[at])) return isRightToLeft ? 1 : 0;
    if (!isRightToLeft) return around.every((at) => levelOfWords(at) > 0) ? 1 : 0;
    return around.every((at) => kinds[at] !== 'R') && around.some((at) => kinds[at] === 'L') ? 2 : 1;
  });
}

function orderLine<Run extends TextRun>(line: readonly Run[], isOnRightToLeftPage: boolean): Run[] {
  // PDF.js marks some line ends with an empty run that is placed on the next line.
  const listed = line.filter(({ str }) => str !== '');
  const [first] = listed;
  if (!first || !listed.some(({ dir }) => dir === 'rtl')) return [...line];

  // From left to right first. Producers write the runs of a line in either order.
  const [a = 1, b = 0] = first.transform;
  const size = Math.hypot(a, b) || 1;
  const along = ({ transform: [, , , , x = 0, y = 0] }: Run) => (x * a + y * b) / size;
  listed.sort((left, right) => along(left) - along(right));
  const runs = listed.flatMap((run, index) => {
    const next = listed[index + 1];
    const gap = next ? along(next) - along(run) - run.width : 0;
    if (gap < MIN_SPACE * size || /\s$/.test(run.str) || /^\s/.test(next?.str ?? '')) return [run];
    // PDF.js adds the spaces between runs itself, but not when the file lists them backwards.
    const [, , c = 0, d = 0, x = 0, y = 0] = run.transform;
    const transform = [a, b, c, d, x + (a / size) * run.width, y + (b / size) * run.width];
    return [run, { ...run, str: ' ', dir: 'ltr', transform, width: gap }];
  });
  // The file does not say which direction a line has as a whole. Its own letters decide, or
  // those of the page, because a sentence may contain a long phrase in another script.
  const levels = levelsOf(runs, isOnRightToLeftPage || isMostlyRightToLeft(runs));
  for (const level of [2, 1]) {
    for (let start = 0; start < runs.length; start++) {
      let end = start;
      while (end < runs.length && (levels[end] as number) >= level) end++;
      if (end - start < 2) continue;
      runs.splice(start, end - start, ...runs.slice(start, end).reverse());
      levels.splice(start, end - start, ...levels.slice(start, end).reverse());
      start = end;
    }
  }
  const hasEOL = line.some((run) => run.hasEOL);
  const ordered = [...runs, ...line.filter(({ str }) => str === '')];
  return ordered.map((run, index) => ({ ...run, hasEOL: hasEOL && index === ordered.length - 1 }));
}

/**
 * Puts text with right-to-left scripts into the order in which it is read. PDF.js returns the
 * runs of a line as the file lists them, which is mostly from left to right on the page. A
 * selection would then lose the words at both ends, and quotes would be in the wrong order.
 * Lines without such text stay as they are.
 */
export function inReadingOrder<Run extends TextRun>(items: readonly Run[]): Run[] {
  const lines: Run[][] = [[]];
  for (const item of items) {
    lines.at(-1)?.push(item);
    if (item.hasEOL) lines.push([]);
  }
  const isOnRightToLeftPage = isMostlyRightToLeft(items);
  return lines.flatMap((line) => orderLine(line, isOnRightToLeftPage));
}
