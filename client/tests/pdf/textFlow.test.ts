import { describe, expect, it } from 'vitest';
import { inReadingOrder, type TextRun } from '../../src/pdf/textFlow';

/** Runs of one line from left to right on the page, each ten units after the one before. */
function line(...texts: string[]): TextRun[] {
  return texts.map((str, index) => ({
    str,
    dir: /[\u0590-\u06ff]/.test(str) ? 'rtl' : 'ltr',
    transform: [12, 0, 0, 12, 50 + index * 10, 700],
    width: 10,
    hasEOL: index === texts.length - 1,
  }));
}

const read = (runs: readonly TextRun[]) => inReadingOrder(runs).map(({ str }) => str).join('');

describe('inReadingOrder', () => {
  it('leaves lines without right-to-left text alone, even when their runs overlap or go back', () => {
    const runs = line('second', 'first').map((run, index) => ({ ...run, transform: [12, 0, 0, 12, 90 - index * 40, 700] }));
    expect(inReadingOrder(runs)).toEqual(runs);
    expect(inReadingOrder([])).toEqual([]);
  });

  it.each([
    ['words', ['עולם', ' ', 'שלום'], 'שלום עולם'],
    ['a sentence with a number', ['.', 'שנה', ' ', '2026', ' ', 'המספר'], 'המספר 2026 שנה.'],
    ['a range of numbers', ['2027', ' - ', '2026', ' ', 'שנים'], 'שנים 2026 - 2027'],
    ['a phrase in another script', ['באמצע', ' ', 'PDF', ' ', 'files', ' ', 'המילים'], 'המילים PDF files באמצע'],
    ['a phrase that ends with a number', ['סוף', ' ', 'PDF', ' ', '2.0', ' ', 'התקן'], 'התקן PDF 2.0 סוף'],
  ])('reads right-to-left lines: %s', (_, visual, expected) => {
    expect(read(line(...visual))).toBe(expected);
  });

  it.each([
    ['one phrase', ['The word', ' ', 'עולם', ' ', 'שלום', ' ', 'means hello world'], 'The word שלום עולם means hello world'],
    ['a phrase with a number', ['The year', ' ', 'שנה', ' ', '2026', ' ', 'בשנת', ' ', 'in Hebrew'], 'The year בשנת 2026 שנה in Hebrew'],
    ['a number beside a word', ['Page', ' ', '12', ' ', 'שלום', ' ', 'of the book'], 'Page 12 שלום of the book'],
    ['words apart from each other', ['Between', ' ', 'שלום', ' ', 'and', ' ', 'עולם'], 'Between שלום and עולם'],
  ])('keeps left-to-right lines and reads the words in them: %s', (_, visual, expected) => {
    expect(read(line(...visual))).toBe(expected);
  });

  it('reads a line with a long phrase in another script like the page around it', () => {
    const phrase = line('באמצע', ' ', 'a long phrase in English', ' ', 'המילים');
    const around = line('שורה ארוכה בעברית שנמצאת באותו עמוד ממש');
    expect(read([...around, ...phrase])).toContain('המילים a long phrase in English באמצע');
    expect(read(phrase)).toContain('באמצע a long phrase in English המילים');
  });

  it('gives the same result when the file lists the runs from right to left', () => {
    const visual = line('באמצע', ' ', '2026', ' ', 'English', ' ', 'המילים');
    const reversed = visual.toReversed().map((run, index) => ({ ...run, hasEOL: index === visual.length - 1 }));
    expect(read(reversed)).toBe(read(visual));
  });

  it('adds the spaces that PDF.js leaves out between runs listed from right to left', () => {
    const [last, , middle, , first] = line('באמצע', ' ', 'המילים', ' ', 'של') as [TextRun, TextRun, TextRun, TextRun, TextRun];
    const ordered = inReadingOrder([{ ...first, hasEOL: false }, middle, { ...last, hasEOL: true }]);
    expect(ordered.map(({ str }) => str).join('')).toBe('של המילים באמצע');
    expect(ordered[1]).toMatchObject({ transform: [12, 0, 0, 12, 80, 700], width: 10, hasEOL: false });
    expect(ordered.at(-1)?.hasEOL).toBe(true);
    // Letters that are placed one by one stay together.
    const letters = [...'שלום'].map((str, index) => ({ ...first, str, transform: [12, 0, 0, 12, 90 - index * 10, 700] }));
    expect(read(letters.map((letter) => ({ ...letter, hasEOL: false })))).toBe('שלום');
  });

  it('follows the text on a page that is turned', () => {
    const runs = line('עולם', ' ', 'שלום').map((run, index) => ({ ...run, transform: [0, -12, 12, 0, 300, 600 - index * 10] }));
    expect(read(runs)).toBe('שלום עולם');
  });

  it('keeps each line to itself, with its end after the last run', () => {
    // The end of the first line is an empty run that PDF.js places at the start of the second.
    const first = line('עולם', ' ', 'שלום').map((run) => ({ ...run, hasEOL: false }));
    const end = { str: '', dir: 'ltr', transform: [12, 0, 0, 12, 10, 680], width: 0, hasEOL: true };
    const ordered = inReadingOrder([...first, end, ...line('שנייה', ' ', 'שורה')]);
    expect(ordered.map(({ str, hasEOL }) => (hasEOL ? `${str}|` : str)).join('')).toBe('שלום עולם|שורה שנייה|');
  });
});
