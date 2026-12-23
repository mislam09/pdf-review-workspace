import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { PdfPageView, type PdfPageViewProps } from '../pdf/PdfPageView';
import { reveal } from '../pdf/reveal';
import type { PageZoom, ViewRef } from './usePageZoom';
import styles from './Viewer.module.css';

export interface ViewerHandle {
  /** Moves the keyboard to the page: to the crosshair of a drawing tool, otherwise to scrolling. */
  focus(): void;
  /** Scrolls to the selected mark if the view has become too small for it. Returns a way to call it off. */
  revealSelectedMark(): (() => void) | undefined;
}

interface ViewerProps extends Omit<PdfPageViewProps, 'pageIndex' | 'zoom' | 'ref'> {
  /** Null until the first page has been measured. */
  readonly zoom: PageZoom | null;
  readonly pageRef: PdfPageViewProps['ref'];
  /** Measures the room for a page. */
  readonly viewRef: ViewRef;
  /** Turns pages by the given number. */
  readonly onTurnPage: (step: 1 | -1) => void;
  /** Message or hint shown over the lower edge of the page. */
  readonly message: ReactNode;
  readonly ref: Ref<ViewerHandle>;
}

/** The scrolling area with the page. It has the keyboard focus while the document is being read. */
export function Viewer({ zoom, pageRef, viewRef, onTurnPage, message, ref, ...page }: ViewerProps) {
  const scroller = useRef<HTMLDivElement | null>(null);
  /** How far the page is scrolled, from 0 at its start to 1 at its end. */
  const progress = useRef({ x: 0.5, y: 0 });
  const isTouch = useRef(false);

  const drawingLayer = () => scroller.current?.querySelector<HTMLElement>('[role="application"]');
  useImperativeHandle(ref, () => ({
    focus: () => (drawingLayer() ?? scroller.current)?.focus(),
    revealSelectedMark: () => reveal(scroller.current?.querySelector('[data-mark-id][aria-pressed="true"]')),
  }));

  const setScroller = useCallback(
    (element: HTMLDivElement) => {
      scroller.current = element;
      const stopMeasuring = viewRef(element);
      return () => {
        scroller.current = null;
        stopMeasuring();
      };
    },
    [viewRef],
  );

  const rememberProgress = () => {
    const view = scroller.current;
    if (!view) return;
    const [roomX, roomY] = [view.scrollWidth - view.clientWidth, view.scrollHeight - view.clientHeight];
    progress.current = { x: roomX > 0 ? view.scrollLeft / roomX : 0.5, y: roomY > 0 ? view.scrollTop / roomY : 0 };
  };

  const shownPage = zoom?.pageIndex;
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [shownPage]);

  // Zooming keeps the place that is being read in view, and the top of the page at the top.
  const scale = zoom?.scale;
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view) return;
    view.scrollLeft = progress.current.x * (view.scrollWidth - view.clientWidth);
    view.scrollTop = progress.current.y * (view.scrollHeight - view.clientHeight);
  }, [scale]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const view = event.currentTarget;
    // Leads back to a drawing tool after its page was turned. The hint for the tool begins with Enter.
    if (event.key === 'Enter' && event.target === view) drawingLayer()?.focus();
    // The arrows keep scrolling a page that is wider than the view.
    const canScrollSideways = view.scrollWidth > view.clientWidth;
    const turnsForward = event.key === 'PageDown' || (event.key === 'ArrowRight' && !canScrollSideways);
    const turnsBack = event.key === 'PageUp' || (event.key === 'ArrowLeft' && !canScrollSideways);
    if (!turnsForward && !turnsBack) return;
    event.preventDefault();
    // A mark or drawing layer that has the focus goes away with its page.
    view.focus({ preventScroll: true });
    onTurnPage(turnsForward ? 1 : -1);
  };

  return (
    <main className={styles.viewer}>
      <div
        ref={setScroller}
        className={styles.scroller}
        role="group"
        aria-label="Page view"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={rememberProgress}
        onPointerDown={(event) => {
          isTouch.current = event.pointerType === 'touch';
        }}
        onMouseDown={(event) => {
          // For a tap, browsers send this only after the note was placed and its text field has the
          // focus. The page would take it back.
          if (isTouch.current && page.tool === 'note') event.preventDefault();
        }}
      >
        <div className={styles.sheet}>
          {zoom && <PdfPageView ref={pageRef} pageIndex={zoom.pageIndex} zoom={zoom.scale} {...page} />}
        </div>
      </div>
      {message}
    </main>
  );
}
