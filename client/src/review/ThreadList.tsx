import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { VisibleMark } from '../sync/project';
import { Button } from '../ui/Button';
import { count } from '../ui/format';
import { Thread } from './Thread';
import styles from './ThreadList.module.css';

interface ThreadListProps {
  /** All marks of the document in the order of their numbers. */
  readonly marks: readonly VisibleMark[];
  readonly hidesResolved: boolean;
  readonly canWrite: boolean;
  /** The page being read; its threads are brought into view when it changes. */
  readonly pageIndex: number;
  readonly selectedMarkId: string | null;
  readonly hoveredMarkId: string | null;
  readonly onSelectMark: (markId: string, pageIndex: number) => void;
  readonly onHoverMark: (markId: string | null) => void;
  readonly onShowAll: () => void;
  /** Called when the last thread leaves the list and takes the focus with it. Must be stable. */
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
  const list = useRef<HTMLDivElement>(null);
  const pages = useMemo(() => {
    const listed = hidesResolved ? marks.filter((mark) => !mark.resolved) : marks;
    return [...Map.groupBy(listed, (mark) => mark.pageIndex)];
  }, [marks, hidesResolved]);

  const showPage = useEffectEvent((shown: number) => {
    // A thread that was just chosen is in view already, and one being written in must not move.
    const isSelectionHere = marks.some((mark) => mark.id === selectedMarkId && mark.pageIndex === shown);
    if (isSelectionHere || document.activeElement instanceof HTMLTextAreaElement) return;
    list.current?.querySelector(`[data-page="${shown}"]`)?.scrollIntoView({ block: 'start' });
  });
  useEffect(() => showPage(pageIndex), [pageIndex]);

  const expectRemoval = useCallback(
    (markId: string) => {
      const threads = [...(list.current?.querySelectorAll<HTMLElement>('[data-thread-id]') ?? [])];
      const index = threads.findIndex((thread) => thread.dataset.threadId === markId);
      const neighbour = threads[index + 1] ?? threads[index - 1];
      return () => {
        const focused = document.activeElement;
        // Depending on what is faster, the thread is still there with the focus or gone already.
        if (focused !== document.body && !threads[index]?.contains(focused)) return;
        if (neighbour) neighbour.querySelector('button')?.focus();
        else onEmptied();
      };
    },
    [onEmptied],
  );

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
    <div ref={list}>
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
              hidesResolved={hidesResolved}
              expectRemoval={expectRemoval}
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
