import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';

const THREAD = '[data-thread-id]';

/**
 * A thread that leaves the list takes the keyboard focus with it, whether it was deleted here,
 * deleted by somebody else or hidden by the filter. This passes the focus on to the thread
 * that moves up into its place. Returns the handlers for the element that holds the threads.
 */
export function useRemovedThreadFocus(
  list: RefObject<HTMLElement | null>,
  /** The marks in the list, in order. */
  listedIds: readonly string[],
  /** Called when no thread is left to take the focus. */
  onEmptied: () => void,
) {
  const focusedId = useRef<string | null>(null);
  const previousIds = useRef(listedIds);

  useLayoutEffect(() => {
    const id = focusedId.current;
    const index = id === null ? -1 : previousIds.current.indexOf(id);
    previousIds.current = listedIds;
    if (id === null || index < 0 || listedIds.includes(id)) return;
    focusedId.current = null;
    const threads = list.current?.querySelectorAll(THREAD) ?? [];
    const successor = threads[Math.min(index, threads.length - 1)];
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
