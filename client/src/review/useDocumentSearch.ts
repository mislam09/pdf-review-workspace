import { useEffect, useRef, useState } from 'react';
import type { PdfHandle } from '../pdf/engine';
import { PdfTextSearch, type SearchMatch } from '../pdf/search';
import { firstMatchFrom, stepMatch, type Direction } from './searchNavigation';

/** Waits for a pause in typing, so that the pages do not flip at every letter. */
const TYPING_PAUSE_MS = 200;
/** Every page of a long document reports its progress; the screen needs that far less often. */
const PROGRESS_INTERVAL_MS = 150;

interface SearchResults {
  /** While 'waiting' for a pause in typing, the matches are still those of the previous query. */
  readonly status: 'idle' | 'waiting' | 'searching' | 'done' | 'failed';
  readonly matches: readonly SearchMatch[];
  readonly activeIndex: number | null;
  readonly pagesSearched: number;
  readonly documentHasText: boolean;
}

const NO_RESULTS: SearchResults = {
  status: 'idle',
  matches: [],
  activeIndex: null,
  pagesSearched: 0,
  documentHasText: true,
};

export interface DocumentSearch extends SearchResults {
  readonly query: string;
  readonly pageCount: number;
  readonly activeMatch: SearchMatch | null;
  readonly changeQuery: (text: string) => void;
  readonly step: (direction: Direction) => void;
  readonly clear: () => void;
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

/**
 * Searches the open document while the query is typed. A new query stops the search before
 * it. The first match is shown as soon as it is found; counting goes on in the background.
 */
export function useDocumentSearch(
  pdf: PdfHandle,
  pageIndex: number,
  onShowPage: (pageIndex: number) => void,
): DocumentSearch {
  // One index per document, because it keeps the text of the pages it has read.
  const [index] = useState(() => new PdfTextSearch(pdf));
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(NO_RESULTS);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  const find = async (text: string, signal: AbortSignal) => {
    await pause(TYPING_PAUSE_MS, signal);
    setResults({ ...NO_RESULTS, status: 'searching' });
    let first: number | null = null;
    let reportedAt = -Infinity;

    const report = (matches: readonly SearchMatch[], change: Partial<SearchResults>) => {
      if (first === null) {
        first = firstMatchFrom(matches, pageIndex, change.status === 'done');
        const match = first === null ? undefined : matches[first];
        if (match) onShowPage(match.pageIndex);
      }
      // The reader may have moved on to another match while the search was still running.
      setResults((current) => ({ ...current, ...change, matches, activeIndex: current.activeIndex ?? first }));
    };

    const { matches, documentHasText } = await index.search(text, {
      signal,
      onProgress: (found, pagesSearched) => {
        const isFirstMatch = first === null && firstMatchFrom(found, pageIndex, false) !== null;
        const now = performance.now();
        if (!isFirstMatch && now - reportedAt < PROGRESS_INTERVAL_MS) return;
        reportedAt = now;
        report(found, { pagesSearched });
      },
    });
    report(matches, { status: 'done', documentHasText, pagesSearched: pdf.pageCount });
  };

  const changeQuery = (text: string) => {
    running.current?.abort();
    setQuery(text);
    if (text.trim() === '') {
      setResults(NO_RESULTS);
      return;
    }
    setResults((current) => ({ ...current, status: 'waiting' }));
    const controller = new AbortController();
    running.current = controller;
    find(text, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.error('The document could not be searched', error);
      setResults({ ...NO_RESULTS, status: 'failed' });
    });
  };

  const { status, matches, activeIndex } = results;
  const step = (direction: Direction) => {
    if (status === 'waiting') return;
    const next = stepMatch(matches, activeIndex, pageIndex, direction);
    const match = next === null ? undefined : matches[next];
    if (!match) return;
    setResults((current) => ({ ...current, activeIndex: next }));
    onShowPage(match.pageIndex);
  };

  return {
    ...results,
    query,
    pageCount: pdf.pageCount,
    activeMatch: activeIndex === null ? null : (matches[activeIndex] ?? null),
    changeQuery,
    step,
    clear: () => changeQuery(''),
  };
}
