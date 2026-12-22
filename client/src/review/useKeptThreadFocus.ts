import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';

const THREAD = '[data-thread-id]';

/**
 * A thread that leaves the list takes the keyboard focus with it, whether it was deleted here,
 * deleted by somebody else or hidden by the filter. This passes the focus on to the thread
 * that moves up into its place. A thread that only loses the focused control, for example
 * because the change needs a decision now, keeps the focus. Returns the handlers for the
 * element that holds the threads.
 */
export function useKeptThreadFocus(
  list: RefObject<HTMLElement | null>,
  /** The marks in the list, in order. */
  listedIds: readonly string[],
  /** Called when no thread is left to take the focus. */
  onEmptied: () => void,
) {
  const focusedId = useRef<string | null>(null);
  const previousIds = useRef(listedIds);

  useLayoutEffect(() => {
    const index = focusedId.current === null ? -1 : previousIds.current.indexOf(focusedId.current);
    previousIds.current = listedIds;
    if (index < 0 || document.activeElement !== document.body) return;
    const ownIndex = listedIds.indexOf(focusedId.current ?? '');
    const threads = list.current?.querySelectorAll(THREAD) ?? [];
    const successor = threads[ownIndex >= 0 ? ownIndex : Math.min(index, threads.length - 1)];
    focusedId.current = null;
    if (successor) successor.querySelector('button')?.focus();
    else onEmptied();
  }, [list, listedIds, onEmptied]);

  return {
    onFocus: (event: FocusEvent) => {
      focusedId.current = event.target.closest<HTMLElement>(THREAD)?.dataset.threadId ?? null;
    },
    // React does not report a blur for elements it removes, which is what tells both cases apart.
    onBlur: () => {
      focusedId.current = null;
    },
  };
}
