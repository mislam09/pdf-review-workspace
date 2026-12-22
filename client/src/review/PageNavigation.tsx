import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { IconButton } from '../ui/Button';
import { parsePageNumber } from './pageNumber';
import styles from './PageNavigation.module.css';

interface PageNavigationProps {
  /** Zero-based. */
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly onChange: (pageIndex: number) => void;
}

export function PageNavigation({ pageIndex, pageCount, onChange }: PageNavigationProps) {
  /** What is being typed; null while the field simply shows the current page. */
  const [typed, setTyped] = useState<string | null>(null);

  const commit = () => {
    const page = typed === null ? null : parsePageNumber(typed, pageCount);
    setTyped(null);
    if (page !== null) onChange(page - 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      commit();
      event.currentTarget.select();
    } else if (event.key === 'Escape' && typed !== null) {
      event.stopPropagation();
      setTyped(null);
    }
  };

  return (
    <div role="group" aria-label="Pages" className={styles.pages}>
      <IconButton
        icon={ChevronLeft}
        label="Previous page"
        disabled={pageIndex === 0}
        onClick={() => onChange(pageIndex - 1)}
      />
      <input
        className={styles.input}
        aria-label="Page"
        inputMode="numeric"
        autoComplete="off"
        value={typed ?? String(pageIndex + 1)}
        onChange={(event) => setTyped(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      <span className={styles.count}>of {pageCount}</span>
      <IconButton
        icon={ChevronRight}
        label="Next page"
        disabled={pageIndex === pageCount - 1}
        onClick={() => onChange(pageIndex + 1)}
      />
    </div>
  );
}
