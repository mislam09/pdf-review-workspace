import type { PdfHandle } from './engine';
import { lineJoint } from './textFlow';

/** Part of one text item. Offsets count UTF-16 units, like DOM text positions. */
export interface TextRange {
  readonly itemIndex: number;
  readonly start: number;
  readonly end: number;
}

export interface SearchMatch {
  readonly pageIndex: number;
  /** Position among the matches of its page, from 0. */
  readonly matchIndex: number;
  /** One range per text item that the match touches. */
  readonly ranges: readonly TextRange[];
}

export interface SearchResult {
  readonly matches: readonly SearchMatch[];
  /** False when no page has any text, as in a scan; searching such a document cannot succeed. */
  readonly documentHasText: boolean;
}

interface SearchableItem {
  readonly str: string;
  readonly hasEOL: boolean;
}

/** A page's text prepared for matching, with the way back from each unit to its source. */
export interface PageText {
  readonly folded: string;
  readonly itemIndexes: readonly number[];
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/**
 * Stands for a hyphen that may only be there because of a line break. Queries may match it,
 * as a hyphen, or pass over it.
 */
const OPTIONAL_HYPHEN = '\u0001';

const PLAIN_PUNCTUATION = new Map([
  ...[...'\u2018\u2019\u201a\u201b\u2032'].map((quote) => [quote, "'"] as const),
  ...[...'\u201c\u201d\u201e\u201f\u2033'].map((quote) => [quote, '"'] as const),
  ...[...'\u2010\u2011\u2012\u2013\u2014\u2015\u2212'].map((dash) => [dash, '-'] as const),
]);

/**
 * Accents and vowel points that readers often leave out when typing, plus invisible
 * formatting characters. Marks that change the letter, as in Japanese or Hindi, are kept.
 */
const IGNORED =
  /(?![\u3099\u309a])(?=\p{Mn})\p{Script=Inherited}|[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0640]|\p{Cf}/gu;

/** Reduces a character to what it is compared by: no case, accents or typographic variants. */
function fold(character: string): string {
  if (character < '\u0080') return character.toLowerCase();
  if (character === '\u00ad') return OPTIONAL_HYPHEN;
  const plain = PLAIN_PUNCTUATION.get(character);
  if (plain) return plain;
  // Going through upper case also unites ß with ss and the two forms of the Greek sigma.
  return character.normalize('NFKD').replace(IGNORED, '').normalize('NFKC').toUpperCase().toLowerCase();
}

export function buildPageText(items: readonly SearchableItem[]): PageText {
  let folded = '';
  let atLineBreak = false;
  const itemIndexes: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  const append = (text: string, itemIndex: number, start: number, end: number) => {
    folded += text;
    for (let unit = 0; unit < text.length; unit++) {
      itemIndexes.push(itemIndex);
      starts.push(start);
      ends.push(end);
    }
  };

  items.forEach(({ str, hasEOL }, itemIndex) => {
    let start = 0;
    for (const character of str) {
      const end = start + character.length;
      const text = fold(character);
      if (text.trim() === '' && text !== '') {
        if (folded !== '' && !folded.endsWith(' ')) append(' ', itemIndex, start, end);
        atLineBreak = false;
      } else if (text === '') {
        // Keeps an accent stored as a separate character inside the range of its letter.
        if (itemIndexes.at(-1) === itemIndex) ends[ends.length - 1] = end;
      } else {
        if (atLineBreak && folded !== '' && !folded.endsWith(' ')) {
          const joint = folded.endsWith(OPTIONAL_HYPHEN) ? 'none' : lineJoint(folded.slice(-3), text);
          if (joint === 'hyphen') folded = folded.slice(0, -1) + OPTIONAL_HYPHEN;
          else if (joint === 'space') append(' ', itemIndex, start, start);
        }
        atLineBreak = false;
        append(text, itemIndex, start, end);
      }
      start = end;
    }
    atLineBreak ||= hasEOL;
  });
  return { folded, itemIndexes, starts, ends };
}

/** Null when the query has nothing to look for. */
function compileQuery(query: string): RegExp | null {
  const folded = Array.from(query, fold)
    .join('')
    .replaceAll(OPTIONAL_HYPHEN, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (folded === '') return null;
  const units = folded
    .split('')
    .map((unit) => (unit === '-' ? `[-${OPTIONAL_HYPHEN}]` : unit.replace(/[\\^$.*+?()[\]{}|/]/, String.raw`\$&`)));
  return new RegExp(units.join(`${OPTIONAL_HYPHEN}?`), 'g');
}

function rangesBetween({ itemIndexes, starts, ends }: PageText, from: number, to: number): TextRange[] {
  const ranges: TextRange[] = [];
  for (let unit = from; unit < to; unit++) {
    const itemIndex = itemIndexes[unit] as number;
    const start = starts[unit] as number;
    const end = ends[unit] as number;
    if (start === end) continue;
    const last = ranges.at(-1);
    if (last?.itemIndex === itemIndex) ranges[ranges.length - 1] = { ...last, end };
    else ranges.push({ itemIndex, start, end });
  }
  return ranges;
}

function matchPage(page: PageText, pageIndex: number, pattern: RegExp): SearchMatch[] {
  return Array.from(page.folded.matchAll(pattern), (match, matchIndex) => ({
    pageIndex,
    matchIndex,
    ranges: rangesBetween(page, match.index, match.index + match[0].length),
  }));
}

/** Matches of a query on one page. Used directly in tests; the app goes through PdfTextSearch. */
export function findInPage(page: PageText, pageIndex: number, query: string): SearchMatch[] {
  const pattern = compileQuery(query);
  return pattern ? matchPage(page, pageIndex, pattern) : [];
}

/** Searches one open document. Each page's text is read once, when a search first needs it. */
export class PdfTextSearch {
  readonly #pdf: Pick<PdfHandle, 'pageCount' | 'getTextContent'>;
  readonly #pages = new Map<number, Promise<PageText>>();

  constructor(pdf: Pick<PdfHandle, 'pageCount' | 'getTextContent'>) {
    this.#pdf = pdf;
  }

  #pageText(pageIndex: number): Promise<PageText> {
    let page = this.#pages.get(pageIndex);
    if (!page) {
      page = this.#pdf
        .getTextContent(pageIndex)
        .then(({ items }) => buildPageText(items.filter((item) => 'str' in item)));
      this.#pages.set(pageIndex, page);
      // A failed page is read again next time instead of failing for good.
      page.catch(() => this.#pages.delete(pageIndex));
    }
    return page;
  }

  /**
   * Finds every match in page order. `onProgress` receives the matches so far after each
   * page, so that results can be shown before a long document has been read completely.
   */
  async search(
    query: string,
    {
      signal,
      onProgress,
    }: { signal?: AbortSignal; onProgress?: (matches: readonly SearchMatch[], pagesSearched: number) => void } = {},
  ): Promise<SearchResult> {
    signal?.throwIfAborted();
    const pattern = compileQuery(query);
    if (!pattern) return { matches: [], documentHasText: true };
    let matches: readonly SearchMatch[] = [];
    let documentHasText = false;
    for (let pageIndex = 0; pageIndex < this.#pdf.pageCount; pageIndex++) {
      const page = await this.#pageText(pageIndex);
      signal?.throwIfAborted();
      documentHasText ||= page.folded !== '';
      matches = [...matches, ...matchPage(page, pageIndex, pattern)];
      onProgress?.(matches, pageIndex + 1);
    }
    return { matches, documentHasText };
  }
}
