import { X } from 'lucide-react';
import { useCallback, useRef } from 'react';
import type { ReviewState } from '../storage/profileStore';
import { Button, IconButton } from '../ui/Button';
import { RadioGroup } from '../ui/RadioGroup';
import { AttentionList, needsAttention } from './AttentionList';
import styles from './CommentsSidebar.module.css';
import { useDrafts } from './drafts';
import { NoteComposer } from './NoteComposer';
import { useReview } from './reviewContext';
import { StrandedDrafts, strandedForms } from './StrandedDrafts';
import { ThreadList } from './ThreadList';

export type ThreadFilter = 'all' | 'unresolved';

interface CommentsSidebarProps {
  readonly review: ReviewState;
  readonly pageIndex: number;
  readonly filter: ThreadFilter;
  readonly onFilterChange: (filter: ThreadFilter) => void;
  readonly selectedMarkId: string | null;
  /** The mark under the pointer on the page. */
  readonly hoveredMarkId: string | null;
  readonly onSelectMark: (markId: string, pageIndex: number) => void;
  readonly onHoverMark: (markId: string | null) => void;
  readonly onGoToPage: (pageIndex: number) => void;
  readonly noteNumber: number;
  readonly onNoteSaved: (markId: string) => void;
  readonly onNoteCancelled: () => void;
  readonly isAttentionRequested: boolean;
  readonly onAttentionShown: () => void;
  readonly onExport: () => void;
  /** Shows only the new note, where the list would leave no room for the page. */
  readonly composerOnly: boolean;
  /** Closes the drawer; null where the sidebar is always visible. */
  readonly onClose: (() => void) | null;
}

export function CommentsSidebar(props: CommentsSidebarProps) {
  const { review, pageIndex, filter, onFilterChange, onGoToPage, composerOnly, onClose } = props;
  const { drafts } = useReview();
  const { note, forms, discarded } = useDrafts(drafts, ({ getState }) => getState());
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  const { marks } = review;
  const unresolved = marks.filter((mark) => !mark.resolved).length;

  const composer = note && (
    <NoteComposer
      note={note}
      number={props.noteNumber}
      onGoToPage={note.place.pageIndex === pageIndex ? null : () => onGoToPage(note.place.pageIndex)}
      onSaved={props.onNoteSaved}
      onCancelled={props.onNoteCancelled}
    />
  );
  if (composerOnly) {
    return (
      <aside className={styles.sidebar} data-composer-only aria-label="Comments">
        {composer}
      </aside>
    );
  }

  return (
    <aside className={styles.sidebar} aria-label="Comments">
      <div className={styles.header}>
        <h2 ref={heading} tabIndex={-1}>
          Comments
        </h2>
        <RadioGroup
          label="Show"
          className={styles.filter}
          value={filter}
          onChange={onFilterChange}
          options={[
            { value: 'all', content: <FilterText name="All" count={marks.length} /> },
            { value: 'unresolved', content: <FilterText name="Unresolved" count={unresolved} /> },
          ]}
        />
        {onClose && <IconButton icon={X} label="Close comments" onClick={onClose} />}
      </div>
      {composer}
      <div className={styles.scroller}>
        {needsAttention(review) && (
          <AttentionList
            review={review}
            isRequested={props.isAttentionRequested}
            onShown={props.onAttentionShown}
            currentPage={pageIndex}
            onGoToPage={onGoToPage}
            onSelectMark={props.onSelectMark}
            onEmpty={focusHeading}
            onExport={props.onExport}
          />
        )}
        <StrandedDrafts forms={strandedForms(forms, marks)} onSettled={focusHeading} />
        <ThreadList
          marks={marks}
          hidesResolved={filter === 'unresolved'}
          canWrite={review.viewer.editable && review.viewer.role !== 'viewer'}
          pageIndex={pageIndex}
          selectedMarkId={props.selectedMarkId}
          hoveredMarkId={props.hoveredMarkId}
          onSelectMark={props.onSelectMark}
          onHoverMark={props.onHoverMark}
          onShowAll={() => onFilterChange('all')}
          onEmptied={focusHeading}
        />
      </div>
      {discarded && (
        <div className={styles.discarded} role="status">
          <span>Unsaved text was discarded.</span>
          <Button size="small" variant="quiet" onClick={() => drafts.restoreDiscarded()}>
            Restore text
          </Button>
          <IconButton
            size="small"
            icon={X}
            label="Close message"
            onClick={() => {
              drafts.forgetDiscarded();
              focusHeading();
            }}
          />
        </div>
      )}
    </aside>
  );
}

function FilterText({ name, count }: { name: string; count: number }) {
  return (
    <>
      {name} <span className={styles.count}>{count.toLocaleString()}</span>
    </>
  );
}

