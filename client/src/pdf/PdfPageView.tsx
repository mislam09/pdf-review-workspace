import type { PDFPageProxy } from 'pdfjs-dist';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
} from 'react';
import type { AnnotationColor, AnnotationShape } from '../domain/model';
import { DrawingLayer } from './DrawingLayer';
import type { PdfHandle } from './engine';
import { textBoxesToQuads } from './geometry';
import { MARK_COLORS } from './markLayout';
import { MarkOverlay, MarkTints } from './MarkOverlay';
import { findMarkAt, placeMark, type PageMark } from './overlayLayout';
import { clientToPage, pixelsPerUnit } from './pageFrame';
import styles from './PdfPageView.module.css';
import { reveal } from './reveal';
import type { SearchMatch } from './search';
import { SearchHighlights } from './SearchHighlights';
import { linesInRange, measureText, quoteFromLines, selectedRange } from './textSelection';
import { useCanvas, useDevicePixelRatio, useTextLayer } from './usePageRendering';
import { useTextGestures } from './useTextGestures';

export type ReviewTool = 'select' | 'highlight' | 'area' | 'note';

export interface PdfPageViewHandle {
  /**
   * Turns the text selected on the page into a highlight, whichever tool is active. Returns
   * false when no text is selected or the view is read-only. This is the way to highlight
   * without a pointer.
   */
  createHighlightFromSelection(): boolean;
}

export interface PdfPageViewProps {
  readonly pdf: PdfHandle;
  /** Zero-based. */
  readonly pageIndex: number;
  /** CSS pixels per PDF point. */
  readonly zoom: number;
  /** Marks of other pages are ignored, so the whole document's can be passed. */
  readonly marks: readonly PageMark[];
  readonly selectedMarkId: string | null;
  /** Mark pointed at elsewhere, for example in the sidebar. */
  readonly hoveredMarkId?: string | null;
  readonly tool: ReviewTool;
  /** Color of new marks. */
  readonly color: AnnotationColor;
  /** Turns the drawing tools off; marks and text can still be selected. */
  readonly readOnly?: boolean;
  readonly searchMatches?: readonly SearchMatch[];
  readonly activeMatch?: SearchMatch | null;
  readonly onCreate: (shape: AnnotationShape, quote: string | null, pageIndex: number) => void;
  /** Called with null when an empty part of the page is clicked. */
  readonly onSelectMark: (id: string | null) => void;
  readonly onHoverMark?: (id: string | null) => void;
  /** Reports whether createHighlightFromSelection() has something to work with. */
  readonly onTextSelectionChange?: (hasSelection: boolean) => void;
  readonly onRendered?: (pageIndex: number) => void;
  readonly onError?: (error: Error) => void;
  readonly ref?: Ref<PdfPageViewHandle>;
}

type LoadResult =
  | { readonly pdf: PdfHandle; readonly pageIndex: number; readonly attempt: number; readonly page: PDFPageProxy }
  | { readonly pdf: PdfHandle; readonly pageIndex: number; readonly attempt: number; readonly error: Error };

/**
 * Shows one page of a PDF with its selectable text and review marks, and turns gestures into
 * new marks. All shapes are reported in user space; the component keeps no marks of its own.
 */
export function PdfPageView(props: PdfPageViewProps) {
  const { pdf, pageIndex, zoom, onError } = props;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LoadResult | null>(null);
  const reportError = useEffectEvent((error: Error) => onError?.(error));

  useEffect(() => {
    let isCurrent = true;
    pdf.getPage(pageIndex).then(
      (page) => isCurrent && setResult({ pdf, pageIndex, attempt, page }),
      (reason: unknown) => {
        if (!isCurrent) return;
        const error = reason instanceof Error ? reason : new Error(String(reason));
        setResult({ pdf, pageIndex, attempt, error });
        reportError(error);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [pdf, pageIndex, attempt]);

  const loaded = result?.pdf === pdf && result.pageIndex === pageIndex && result.attempt === attempt ? result : null;
  if (loaded && 'page' in loaded) {
    // The key gives every page its own elements, so nothing of the previous one can linger.
    return <LoadedPage key={pageIndex} {...props} page={loaded.page} />;
  }
  // Holding the previous page's size avoids a jump while the next page is looked up.
  const previous = result && 'page' in result ? result.page.getViewport({ scale: zoom }) : null;
  return (
    <div
      className={styles.page}
      style={previous ? { width: previous.width, height: previous.height } : undefined}
      data-testid="pdf-page"
      data-page-index={pageIndex}
      data-render-state={loaded ? 'error' : 'rendering'}
      aria-busy={!loaded}
    >
      {loaded && <PageError onRetry={() => setAttempt((count) => count + 1)} />}
    </div>
  );
}

function PageError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={styles.error} role="alert">
      <p>This page could not be displayed.</p>
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function LoadedPage({
  page,
  pageIndex,
  zoom,
  marks,
  selectedMarkId,
  hoveredMarkId = null,
  tool: requestedTool,
  color,
  readOnly = false,
  searchMatches,
  activeMatch = null,
  onCreate,
  onSelectMark,
  onHoverMark,
  onTextSelectionChange,
  onRendered,
  onError,
  ref,
}: PdfPageViewProps & { page: PDFPageProxy }) {
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [hoveredHere, setHoveredHere] = useState<string | null>(null);

  const viewport = useMemo(() => page.getViewport({ scale: zoom }), [page, zoom]);
  const canvas = useCanvas(canvasRef, page, viewport, attempt);
  const textLayer = useTextLayer(textRef, page, styles.textLayer ?? '', (error) => onError?.(error));
  const state = canvas.state === 'ready' && textLayer === undefined ? 'rendering' : canvas.state;

  const reportOutcome = useEffectEvent(() => {
    if (state === 'ready') onRendered?.(pageIndex);
    if (canvas.error) onError?.(canvas.error);
  });
  useEffect(() => reportOutcome(), [state, viewport]);

  const tool = readOnly ? 'select' : requestedTool;
  const placements = useMemo(
    () => marks.filter((mark) => mark.pageIndex === pageIndex).map((mark) => placeMark(mark, viewport)),
    [marks, pageIndex, viewport],
  );

  const createHighlightFromSelection = useCallback((): boolean => {
    if (readOnly) return false;
    const element = pageRef.current;
    const range = element && textLayer ? selectedRange(textLayer.element) : null;
    if (!element || !textLayer || !range) return false;
    const lines = linesInRange(range, textLayer.element);
    const boxes = lines.flat().flatMap((slice) => measureText({ element, viewport }, slice));
    const quads = textBoxesToQuads(viewport, boxes);
    if (quads.length === 0) return false;
    document.getSelection()?.removeAllRanges();
    onCreate({ kind: 'highlight', geometry: { quads } }, quoteFromLines(lines), pageIndex);
    return true;
  }, [readOnly, textLayer, viewport, onCreate, pageIndex]);
  useImperativeHandle(ref, () => ({ createHighlightFromSelection }), [createHighlightFromSelection]);

  const pointer = useTextGestures({
    textLayer,
    onTextSelected: tool === 'highlight' ? createHighlightFromSelection : null,
    onTextSelectionChange,
  });

  const markAt = (event: MouseEvent<HTMLElement>): PageMark | null =>
    findMarkAt(placements, viewport, clientToPage({ element: event.currentTarget, viewport }, event.clientX, event.clientY));

  const selectedHere = useRef<string | null>(null);
  const selectHere = (id: string | null) => {
    selectedHere.current = id;
    onSelectMark(id);
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (pointer.isPlainClick(event)) selectHere(markAt(event)?.id ?? null);
  };

  const hover = (id: string | null) => {
    if (id === hoveredHere) return;
    setHoveredHere(id);
    onHoverMark?.(id);
  };

  // A mark selected in the sidebar may be scrolled away. One selected on the page is in view,
  // and scrolling would only move it from under the pointer.
  useEffect(() => {
    const isInView = selectedHere.current === selectedMarkId;
    selectedHere.current = null;
    if (selectedMarkId === null || isInView) return;
    return reveal(pageRef.current?.querySelector(`[data-mark-id="${CSS.escape(selectedMarkId)}"]`));
  }, [selectedMarkId]);

  const drawingTool = tool === 'area' || tool === 'note' ? tool : null;
  const isRendered = state !== 'error';
  const pixelRatio = useDevicePixelRatio();
  // A size in whole device pixels lets the browser show the canvas without resampling it.
  const toWholePixels = (length: number) => Math.max(1, Math.round(length * pixelRatio)) / pixelRatio;

  return (
    <div
      ref={pageRef}
      className={styles.page}
      style={
        {
          '--page-width': `${toWholePixels(viewport.width)}px`,
          '--page-height': `${toWholePixels(viewport.height)}px`,
          '--total-scale-factor': pixelsPerUnit(viewport),
          '--mark-color': MARK_COLORS[color].fill,
        } as CSSProperties
      }
      data-testid="pdf-page"
      data-page-index={pageIndex}
      data-render-state={state}
      data-tool={tool}
      data-view-box={viewport.viewBox.join(' ')}
      data-page-rotation={viewport.rotation}
      data-over-mark={hoveredHere !== null || undefined}
      aria-busy={state === 'rendering'}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse' && event.buttons === 0) hover(markAt(event)?.id ?? null);
      }}
      onPointerLeave={() => hover(null)}
      // The drawing layer handles clicks itself, and a page that failed to render has only its button.
      {...(isRendered && !drawingTool && { onPointerDown: pointer.onPointerDown, onClick: handleClick })}
    >
      <div ref={canvasRef} className={styles.canvas} role="img" aria-label={`Page ${pageIndex + 1}`} />
      {isRendered && <MarkTints placements={placements} size={viewport} />}
      {textLayer && isRendered && (
        <SearchHighlights
          pageRef={pageRef}
          viewport={viewport}
          textLayer={textLayer}
          pageIndex={pageIndex}
          matches={searchMatches}
          activeMatch={activeMatch}
        />
      )}
      <div ref={textRef} className={styles.text} hidden={!isRendered} />
      {isRendered && (
        <MarkOverlay
          placements={placements}
          size={viewport}
          selectedMarkId={selectedMarkId}
          hoveredMarkId={hoveredMarkId ?? hoveredHere}
          onSelectMark={selectHere}
        />
      )}
      {drawingTool && isRendered && (
        <DrawingLayer
          key={drawingTool}
          tool={drawingTool}
          color={color}
          viewport={viewport}
          pageNumber={pageIndex + 1}
          onDraw={(shape) => onCreate(shape, null, pageIndex)}
          onClickPage={(point) => selectHere(findMarkAt(placements, viewport, point)?.id ?? null)}
          isOverPin={(point) => findMarkAt(placements, viewport, point)?.kind === 'note'}
        />
      )}
      {!isRendered && <PageError onRetry={() => setAttempt((count) => count + 1)} />}
    </div>
  );
}
