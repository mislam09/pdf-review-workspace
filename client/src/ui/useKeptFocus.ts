import { useEffect } from 'react';

/** Time for the code that removed a control to give the focus to something more fitting. */
const GRACE_MS = 50;

/** An element and everything around it, from the inside out. */
function withAncestors(element: Element | null): Element[] {
  const path: Element[] = [];
  for (let next = element; next !== null; next = next.parentElement) path.push(next);
  return path;
}

/**
 * A control that disappears while it has the focus, such as the button of a message that was
 * dismissed, leaves the keyboard and a screen reader nowhere. The focus then moves to the
 * heading of the smallest part of the page that is left around the place.
 */
export function useKeptFocus(): void {
  useEffect(() => {
    let path = withAncestors(document.activeElement);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const remember = (event: FocusEvent) => {
      path = withAncestors(event.target as Element);
    };
    /**
     * Somebody who pressed on an empty place has left the control, and may stay there. A control
     * that was disabled loses the focus too, but that is nobody's choice.
     */
    const forget = () =>
      queueMicrotask(() => {
        const [control] = path;
        const wasLeft = control?.isConnected && !control.matches(':disabled');
        if (wasLeft && document.activeElement === document.body) path = [];
      });
    const moveOn = () => {
      if (path.length === 0 || path[0]?.isConnected) return;
      const surroundings = path.filter((element) => element.isConnected);
      path = [];
      timer = setTimeout(() => {
        if (document.activeElement !== document.body) return;
        const part = surroundings.find((element) => element.querySelector('h1, h2, h3'));
        const heading = part?.querySelector<HTMLElement>('h1, h2, h3');
        if (!heading) return;
        heading.tabIndex = -1;
        heading.focus();
      }, GRACE_MS);
    };

    document.addEventListener('focusin', remember);
    document.addEventListener('focusout', forget);
    const observer = new MutationObserver(moveOn);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('focusin', remember);
      document.removeEventListener('focusout', forget);
    };
  }, []);
}
