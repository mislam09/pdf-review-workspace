import { useCallback, useEffect, useState } from 'react';
import type { PdfHandle } from '../pdf/engine';
import { nextZoomStep, previousZoomStep, toScale, zoomPercent, type Size, type ZoomMode } from './zoom';

/** Used for a page that cannot be measured. The page view reports the problem and offers to try again. */
const LETTER: Size = { width: 612, height: 792 };

interface ShownPage {
  readonly pageIndex: number;
  readonly size: Size;
}

export interface PageZoom {
  /** The page to draw: the requested one as soon as its size is known, until then the one before. */
  readonly pageIndex: number;
  /** CSS pixels per point. */
  readonly scale: number;
  readonly percent: number;
  readonly mode: ZoomMode;
  readonly setMode: (mode: ZoomMode) => void;
  /** Null at the largest or smallest step. */
  readonly zoomIn: (() => void) | null;
  readonly zoomOut: (() => void) | null;
}

/** Ref callback for the element that a page has to fit into. */
export type ViewRef = (element: HTMLElement) => () => void;

/**
 * Turns the chosen zoom into a scale for the page on screen. The fitting modes follow the size
 * of the view, which changes with the window and the sidebar, and the size of each page.
 */
export function usePageZoom(
  pdf: PdfHandle,
  pageIndex: number,
  initialMode: ZoomMode,
): { zoom: PageZoom | null; viewRef: ViewRef } {
  const [mode, setMode] = useState(initialMode);
  const [view, setView] = useState<Size | null>(null);
  const [page, setPage] = useState<ShownPage | null>(null);

  const viewRef = useCallback<ViewRef>((element) => {
    // The content box leaves out padding and scroll bars, so it is exactly the room for a page.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setView({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let isCurrent = true;
    pdf.getPageSize(pageIndex).then(
      (size) => isCurrent && setPage({ pageIndex, size }),
      () => isCurrent && setPage({ pageIndex, size: LETTER }),
    );
    return () => {
      isCurrent = false;
    };
  }, [pdf, pageIndex]);

  if (!view || !page || view.width <= 0 || view.height <= 0) return { zoom: null, viewRef };

  // One pixel less, because a page is drawn in whole device pixels and may be rounded up.
  const percent = zoomPercent(mode, page.size, { width: view.width - 1, height: view.height - 1 });
  const stepTo = (step: number | null) => (step === null ? null : () => setMode({ kind: 'fixed', percent: step }));
  const zoom: PageZoom = {
    pageIndex: page.pageIndex,
    scale: toScale(percent),
    percent,
    mode,
    setMode,
    zoomIn: stepTo(nextZoomStep(percent)),
    zoomOut: stepTo(previousZoomStep(percent)),
  };
  return { zoom, viewRef };
}
