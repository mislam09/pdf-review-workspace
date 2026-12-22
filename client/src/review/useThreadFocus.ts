import { useCallback, useEffect, useRef, useState } from 'react';
import type { VisibleMark } from '../sync/project';

/**
 * Moves the keyboard focus to a thread, waiting for it where necessary: a mark that was just
 * stored reaches the list a moment later, and a closed drawer has to open first.
 */
export function useThreadFocus(marks: readonly VisibleMark[]): (markId: string) => void {
  const [request, setRequest] = useState<{ readonly markId: string } | null>(null);
  const fulfilled = useRef<typeof request>(null);

  useEffect(() => {
    if (!request || fulfilled.current === request) return;
    const thread = document.querySelector(`[data-thread-id="${CSS.escape(request.markId)}"] button`);
    if (!(thread instanceof HTMLElement)) return;
    fulfilled.current = request;
    // Bringing the chosen thread into view is up to the thread itself.
    thread.focus({ preventScroll: true });
  }, [request, marks]);

  return useCallback((markId) => setRequest({ markId }), []);
}
