import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { VisibleMark } from '../sync/project';
import { Button } from '../ui/Button';
import { count } from '../ui/format';
import { useDrafts } from './drafts';
import { useReview } from './reviewContext';
import { Thread } from './Thread';
import styles from './ThreadList.module.css';
import { useRemovedThreadFocus } from './useRemovedThreadFocus';

interface ThreadListProps {
  /** All marks of the document in the order of their numbers. */
  readonly marks: readonly VisibleMark[];
  readonly hidesResolved: boolean;
  readonly canWrite: boolean;
  /** The page being read. Its threads are brought into view when it changes. */
  readonly pageIndex: number;
  readonly selectedMarkId: string | null;
  readonly hoveredMarkId: string | null;
  readonly onSelectMark: (markId: string, pageIndex: number) => void;
  readonly onHoverMark: (markId: string | null) => void;
  readonly onShowAll: () => void;
  /** Called when the last thread leaves the list and had the focus. Must be stable. */
  readonly onEmptied: () => void;
}

export function ThreadList({
  marks,
  hidesResolved,
  canWrite,
  pageIndex,
  selectedMarkId,
  hoveredMarkId,
  onSelectMark,
  onHoverMark,
  onShowAll,
  onEmptied,
}: ThreadListProps) {
  const { drafts } = useReview();
  const list = useRef<HTMLDivElement>(null);
  // Joined to one string, which stays the same while only the text of a form changes.
  const idsWithForms = useDrafts(drafts, ({ getState }) => [...getState().forms.values()].map(({ markId }) => markId).join());
  const listed = useMemo(
    // A discussion that somebody else resolves stays until what is being written in it is settled.
    () => (hidesResolved ? marks.filter((mark) => !mark.resolved || idsWithForms.includes(mark.id)) : marks),
    [marks, hidesResolved, idsWithForms],
  );
  const listedIds = useMemo(() => listed.map((mark) => mark.id), [listed]);
  const pages = useMemo(() => [...Map.groupBy(listed, (mark) => mark.pageIndex)], [listed]);
  const focusHandlers = useRemovedThreadFocus(list, listedIds, onEmptied);

  const showPage = useEffectEvent((shown: number) => {
    // A thread that was just chosen is in view already.
    if (marks.some((mark) => mark.id === selectedMarkId && mark.pageIndex === shown)) return;
    // Whoever is writing or deciding something in the sidebar keeps it in view.
    if (list.current?.closest('aside')?.contains(document.activeElement)) return;
    list.current?.querySelector(`[data-page="${shown}"]`)?.scrollIntoView({ block: 'start' });
  });
  // At first the sidebar shows its top, where changes that need attention are.
  const shownPage = useRef(0);
  useEffect(() => {
    if (shownPage.current === pageIndex) return;
    shownPage.current = pageIndex;
    showPage(pageIndex);
  }, [pageIndex]);

  if (marks.length === 0) return <NoMarks canWrite={canWrite} />;
  if (pages.length === 0) {
    return (
      <div className={styles.empty}>
        <p>{marks.length === 1 ? 'The only discussion is resolved.' : `All ${count(marks.length, 'discussion')} are resolved.`}</p>
        <Button onClick={onShowAll}>Show all</Button>
      </div>
    );
  }
  return (
    <div ref={list} {...focusHandlers}>
      {pages.map(([page, threads]) => (
        <section key={page} aria-label={`Page ${page + 1}`} data-page={page} className={styles.page}>
          <h3 className={styles.heading} data-current={page === pageIndex || undefined}>
            Page {page + 1}
          </h3>
          {threads.map((mark) => (
            <Thread
              key={mark.id}
              mark={mark}
              isSelected={mark.id === selectedMarkId}
              isHovered={mark.id === hoveredMarkId}
              onSelect={onSelectMark}
              onHover={onHoverMark}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function NoMarks({ canWrite }: { canWrite: boolean }) {
  if (!canWrite) {
    return (
      <div className={styles.empty}>
        <p>There are no marks in this document.</p>
      </div>
    );
  }
  return (
    <div className={styles.empty}>
      <p className={styles.emptyTitle}>No marks yet</p>
      <p>Choose a tool and mark something on the page.</p>
      <dl>
        <dt>Highlight text</dt>
        <dd>Drag across a passage.</dd>
        <dt>Highlight area</dt>
        <dd>Drag a rectangle over a figure or a scanned page.</dd>
        <dt>Add note</dt>
        <dd>Click a spot on the page and write a comment.</dd>
      </dl>
      <p>Every mark gets a number and is listed here with its comments.</p>
    </div>
  );
}
