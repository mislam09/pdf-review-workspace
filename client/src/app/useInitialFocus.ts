import { useEffect, useRef, type RefObject } from 'react';

/**
 * Puts the cursor into the first field of a dialog. Left alone, the browser focuses the first
 * control in the document order, which is the dialog's Close button.
 */
export function useInitialFocus<Container extends HTMLElement>(): RefObject<Container | null> {
  const container = useRef<Container>(null);
  useEffect(() => {
    container.current?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  }, []);
  return container;
}
