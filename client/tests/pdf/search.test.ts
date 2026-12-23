import { describe, expect, it, vi } from 'vitest';
import { openPdf } from '../../src/pdf/engine';
import { PdfTextSearch, buildPageText, findInPage, type SearchMatch } from '../../src/pdf/search';
import { joinLines } from '../../src/pdf/textFlow';
import { fixture } from './fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

/** Builds a page from strings; one that ends in "\n" is the last item of its line. */
const toItems = (parts: readonly string[]) =>
  parts.map((part) => ({ str: part.replace(/\n$/, ''), hasEOL: part.endsWith('\n') }));

/** The source text each match covers, item by item. */
function found(parts: readonly string[], query: string): string[] {
  const items = toItems(parts);
  return findInPage(buildPageText(items), 0, query).map((match) =>
    match.ranges.map(({ itemIndex, start, end }) => items[itemIndex]?.str.slice(start, end)).join('|'),
  );
}

describe('findInPage', () => {
  it('ignores case, accents and typographic variants', () => {
    expect(found(['Résumé and RESUME, re\u0301sume\u0301'], 'resume')).toEqual(['Résumé', 'RESUME', 're\u0301sume\u0301']);
    expect(found(['resume'], 'RÉSUMÉ')).toEqual(['resume']);
    expect(found(['Don’t say “no” – ever'], `don't say "no" - ever`)).toEqual(['Don’t say “no” – ever']);
    expect(found(['Straße STRASSE'], 'strasse')).toEqual(['Straße', 'STRASSE']);
    expect(found(['Σίσυφος'], 'σισυφοσ')).toEqual(['Σίσυφος']);
    expect(found(['of\ufb01ce'], 'office')).toEqual(['of\ufb01ce']);
  });

  it('matches scripts other than Latin', () => {
    expect(found(['مُحَمَّد'], 'محمد')).toEqual(['مُحَمَّد']);
    expect(found(['שָׁלוֹם'], 'שלום')).toEqual(['שָׁלוֹם']);
    expect(found(['請核對第三段'], '第三')).toEqual(['第三']);
    // Voiced and unvoiced kana are different letters, and a syllable block is one letter.
    expect(found(['がく かく'], 'かく')).toEqual(['かく']);
    expect(found(['한국'], '하')).toEqual([]);
  });

  it('matches across items and treats white space and line breaks as one space', () => {
    expect(found(['Mar', 'gin no', 'tes'], 'margin notes')).toEqual(['Mar|gin no|tes']);
    expect(found(['first line\n', 'second line'], 'LINE second')).toEqual(['line|second']);
    expect(found(['one', '  ', '\u00a0two'], 'one two')).toEqual(['one| |two']);
    expect(found(['one \n', ' two'], 'one   two')).toEqual(['one |two']);
    expect(found(['foo\n', 'bar'], 'foobar')).toEqual([]);
    expect(found(['第三\n', '段落'], '三段')).toEqual(['三|段']);
  });

  it('finds words broken by a hyphen at the end of a line, with or without the hyphen', () => {
    expect(found(['the docu-\n', 'ment ends'], 'document')).toEqual(['docu-|ment']);
    expect(found(['a well-\n', 'known fact'], 'well-known')).toEqual(['well-|known']);
    expect(found(['soft hy\u00ad\n', 'phen'], 'hyphen')).toEqual(['hy\u00ad|phen']);
    expect(found(['a dash -\n', 'then text'], 'dash - then')).toEqual(['dash -|then']);
    // A hyphen in the middle of a line is part of the word.
    expect(found(['re-sign'], 'resign')).toEqual([]);
  });

  it('takes the query literally and trims it', () => {
    expect(found(['cost (in $) is 3.50 [approx]'], '(in $)')).toEqual(['(in $)']);
    expect(found(['cost 3x50 3.50'], '3.50')).toEqual(['3.50']);
    expect(found(['a\\b ^c'], '\\b ^')).toEqual(['\\b ^']);
    expect(found(['plain'], '  plain ')).toEqual(['plain']);
    expect(found(['anything'], '   ')).toEqual([]);
    expect(found(['anything'], '')).toEqual([]);
  });

  it('numbers matches on the page and does not overlap them', () => {
    const matches = findInPage(buildPageText(toItems(['aaaa'])), 4, 'aa');
    expect(matches.map(({ pageIndex, matchIndex }) => [pageIndex, matchIndex])).toEqual([[4, 0], [4, 1]]);
    expect(found(['🙂 ok 🙂'], '🙂')).toEqual(['🙂', '🙂']);
  });
});

describe('PdfTextSearch', () => {
  it('finds text in a real document, page by page', async () => {
    const pdf = await openPdf(fixture('text-mixed-sizes.pdf'));
    const search = new PdfTextSearch(pdf);
    const { matches } = await search.search('unique MARKER charlie');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ pageIndex: 2, matchIndex: 0 });
    // This phrase starts at the end of one line and ends on the next.
    const across = await search.search('stays the same however many comments');
    expect(across.matches.map(({ pageIndex }) => pageIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(across.matches.every(({ ranges }) => ranges.length === 2)).toBe(true);
    expect((await search.search('not in this file')).matches).toEqual([]);
    await pdf.destroy();
  });

  it('works on rotated pages and reports documents without text', async () => {
    const rotated = await openPdf(fixture('rotated-cropped.pdf'));
    expect((await new PdfTextSearch(rotated).search('second line at')).matches).toHaveLength(4);
    await rotated.destroy();
    const scan = await openPdf(fixture('image-only.pdf'));
    expect(await new PdfTextSearch(scan).search('anything')).toEqual({ matches: [], documentHasText: false });
    await scan.destroy();
  });

  it('finds phrases of right-to-left text as they are read', async () => {
    const pdf = await openPdf(fixture('right-to-left.pdf'));
    const search = new PdfTextSearch(pdf);
    for (const phrase of ['נבדק בשנת 2026', 'PDF viewer חדש', 'חדש שורה שנייה']) {
      expect((await search.search(phrase)).matches, phrase).toHaveLength(1);
    }
    await pdf.destroy();
  });

  function countingSource(pageCount: number) {
    const getTextContent = vi.fn((pageIndex: number) =>
      Promise.resolve({ items: [{ str: `page ${pageIndex}`, hasEOL: false }], styles: {}, lang: null }),
    );
    return { pageCount, getTextContent: getTextContent as never, reads: getTextContent };
  }

  it('reads each page once and reports progress as it goes', async () => {
    const source = countingSource(3);
    const search = new PdfTextSearch(source);
    const progress: [number, number][] = [];
    await search.search('page', { onProgress: (matches, pages) => progress.push([matches.length, pages]) });
    expect(progress).toEqual([[1, 1], [2, 2], [3, 3]]);
    await search.search('page 2');
    expect(source.reads).toHaveBeenCalledTimes(3);
  });

  it('stops when a newer search replaces it', async () => {
    const source = countingSource(50);
    const controller = new AbortController();
    const seen: SearchMatch[][] = [];
    const running = new PdfTextSearch(source).search('page', {
      signal: controller.signal,
      onProgress: (matches) => {
        seen.push([...matches]);
        if (seen.length === 2) controller.abort();
      },
    });
    await expect(running).rejects.toThrow(/abort/i);
    expect(source.reads.mock.calls.length).toBeLessThan(5);
  });

  it('retries a page whose text could not be read', async () => {
    const source = countingSource(1);
    source.reads.mockRejectedValueOnce(new Error('worker busy'));
    const search = new PdfTextSearch(source);
    await expect(search.search('page')).rejects.toThrow('worker busy');
    expect((await search.search('page')).matches).toHaveLength(1);
  });
});

describe('joinLines', () => {
  it('joins lines the way the text reads', () => {
    expect(joinLines(['A review  mark', ' is stored '])).toBe('A review mark is stored');
    expect(joinLines(['docu-', 'ment'])).toBe('docu-ment');
    expect(joinLines(['請核對', '第三段'])).toBe('請核對第三段');
    expect(joinLines(['', '  ', 'only'])).toBe('only');
  });
});
