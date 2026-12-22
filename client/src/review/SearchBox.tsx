import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { KeyboardEvent, Ref } from 'react';
import { IconButton } from '../ui/Button';
import styles from './SearchBox.module.css';
import type { DocumentSearch } from './useDocumentSearch';

interface SearchBoxProps {
  readonly search: DocumentSearch;
  readonly inputRef: Ref<HTMLInputElement>;
  /** Leaves the search; called by Escape in an empty box, and by a button where `closable` is set. */
  readonly onLeave: () => void;
  readonly closable: boolean;
}

/** Position among the matches, or why there is none. Also announced to screen readers. */
function describeResults({ status, matches, activeIndex, documentHasText }: DocumentSearch): string {
  if (status === 'idle') return '';
  if (status === 'failed') return 'Search failed';
  if (activeIndex !== null) return `${activeIndex + 1} of ${matches.length}`;
  if (status === 'waiting' || status === 'searching') return matches.length > 0 ? `${matches.length} found` : 'Searching';
  return documentHasText ? 'No results' : '';
}

export function SearchBox({ search, inputRef, onLeave, closable }: SearchBoxProps) {
  const hasMatches = search.matches.length > 0;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      search.step(event.shiftKey ? 'previous' : 'next');
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      if (search.query === '') onLeave();
      else search.clear();
    }
  };

  return (
    <div role="search" className={styles.search}>
      <div className={styles.box}>
        <Search size={15} aria-hidden="true" className={styles.icon} />
        <input
          ref={inputRef}
          type="search"
          className={styles.input}
          aria-label="Search in document"
          placeholder="Search in document"
          autoComplete="off"
          spellCheck={false}
          value={search.query}
          onChange={(event) => search.changeQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <span role="status" className={styles.results}>
          {describeResults(search)}
        </span>
        {search.status === 'searching' && (
          <progress
            className={styles.progress}
            aria-label="Pages searched"
            value={search.pagesSearched}
            max={search.pageCount}
          />
        )}
      </div>
      <IconButton
        icon={ChevronUp}
        label="Previous match"
        disabled={!hasMatches}
        onClick={() => search.step('previous')}
      />
      <IconButton icon={ChevronDown} label="Next match" disabled={!hasMatches} onClick={() => search.step('next')} />
      {closable && <IconButton icon={X} label="Close search" onClick={onLeave} />}
    </div>
  );
}
