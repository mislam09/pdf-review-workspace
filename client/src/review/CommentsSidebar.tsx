import { X } from 'lucide-react';
import { useCallback, type RefObject } from 'react';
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
  readonly attentionRequest: number;
  readonly onExport: () => void;
  /** Shows only the new note, where the list would leave no room for the page. */
  readonly composerOnly: boolean;
  /** Closes the drawer; null where the sidebar is always visible. */
  readonly onClose: (() => void) | null;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}

export function CommentsSidebar(props: CommentsSidebarProps) {
  const { review, filter, onFilterChange, composerOnly, onClose, headingRef } = props;
  const { drafts } = useReview();
  const { note, forms, discarded } = useDrafts(drafts);
  const focusHeading = useCallback(() => headingRef.current?.focus(), [headingRef]);
  const { marks } = review;
  const unresolved = marks.filter((mark) => !mark.resolved).length;

  const composer = note && (
    <NoteComposer note={note} number={props.noteNumber} onSaved={props.onNoteSaved} onCancelled={props.onNoteCancelled} />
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
        <h2 ref={headingRef} tabIndex={-1}>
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
            focusRequest={props.attentionRequest}
            onGoToPage={props.onGoToPage}
            onSelectMark={props.onSelectMark}
            onEmpty={focusHeading}
            onExport={props.onExport}
          />
        )}
        <StrandedDrafts forms={strandedForms(forms, marks)} />
        <ThreadList
          marks={marks}
          hidesResolved={filter === 'unresolved'}
          canWrite={review.viewer.editable && review.viewer.role !== 'viewer'}
          pageIndex={props.pageIndex}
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
          <IconButton size="small" icon={X} label="Close message" onClick={() => drafts.forgetDiscarded()} />
        </div>
      )}
    </aside>
  );
}

function FilterText({ name, count }: { name: string; count: number }) {
  return (
    <>
      {name} <span className={styles.count}>{count}</span>
    </>
  );
}

