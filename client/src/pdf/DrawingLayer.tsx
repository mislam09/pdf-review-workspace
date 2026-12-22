import type { PageViewport } from 'pdfjs-dist';
import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { AnnotationColor, AnnotationShape } from '../domain/model';
import { clampToPage, cssPointToPdf, cssRectToQuad, rectFromCorners, type CssPoint } from './geometry';
import { MARK_COLORS } from './markLayout';
import { clientToPage } from './pageFrame';
import styles from './PdfPageView.module.css';

/** Shorter drags than this, in CSS pixels, are a click with an unsteady hand. */
const MIN_DRAG = 5;
/** Distance an arrow key moves the crosshair; Shift moves it by a single pixel. */
const KEY_STEP = 10;

const ARROWS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const INSTRUCTIONS = {
  area: 'Drag to mark an area. With the keyboard, move with the arrow keys and press Enter at two opposite corners.',
  note: 'Click to place a note. With the keyboard, move with the arrow keys and press Enter.',
};

interface Gesture {
  readonly input: 'pointer' | 'keyboard';
  /** First corner of an area; null until one is set. */
  readonly anchor: CssPoint | null;
  readonly current: CssPoint;
}

/**
 * Covers the page while a drawing tool is active and turns gestures into shapes. A click that
 * draws nothing is passed on, so that marks can still be selected with these tools.
 */
export function DrawingLayer({
  tool,
  color,
  viewport,
  pageNumber,
  onDraw,
  onClickPage,
  isOverPin,
}: {
  tool: 'area' | 'note';
  color: AnnotationColor;
  viewport: PageViewport;
  pageNumber: number;
  onDraw: (shape: AnnotationShape) => void;
  onClickPage: (point: CssPoint) => void;
  isOverPin: (point: CssPoint) => boolean;
}) {
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const isDragging = gesture?.input === 'pointer';

  useEffect(() => {
    if (!isDragging) return;
    // Listening on the window, because a drag does not need the keyboard focus to be here.
    const cancelOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setGesture(null);
    };
    window.addEventListener('keydown', cancelOnEscape, { capture: true });
    return () => window.removeEventListener('keydown', cancelOnEscape, { capture: true });
  }, [isDragging]);

  /** This layer covers the page exactly, so its own box serves to locate the pointer. */
  const position = (event: PointerEvent<HTMLDivElement>) =>
    clampToPage(viewport, clientToPage({ element: event.currentTarget, viewport }, event.clientX, event.clientY));

  const placeNote = (point: CssPoint) =>
    onDraw({ kind: 'note', geometry: { point: cssPointToPdf(viewport, point) } });

  /** Returns false when the two corners are too close together to mean an area. */
  const placeArea = (from: CssPoint, to: CssPoint): boolean => {
    const rect = rectFromCorners(from, to);
    if (rect.width < MIN_DRAG || rect.height < MIN_DRAG) return false;
    const quad = cssRectToQuad(viewport, rect);
    if (quad) onDraw({ kind: 'area', geometry: { quad } });
    return quad !== null;
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = position(event);
    setGesture({ input: 'pointer', anchor: point, current: point });
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (isDragging && event.isPrimary) setGesture({ ...gesture, current: position(event) });
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    // A drag that Escape cancelled still ends with this event; there is no gesture by then.
    if (!isDragging || !gesture.anchor || !event.isPrimary) return;
    setGesture(null);
    const point = position(event);
    if (tool === 'area') {
      if (!placeArea(gesture.anchor, point)) onClickPage(point);
    } else if (isOverPin(point)) {
      onClickPage(point);
    } else {
      placeNote(point);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isDragging) return;
    const current = gesture?.current ?? { x: viewport.width / 2, y: viewport.height / 2 };
    const arrow = ARROWS[event.key];
    if (arrow) {
      const step = event.shiftKey ? 1 : KEY_STEP;
      const next = clampToPage(viewport, { x: current.x + arrow[0] * step, y: current.y + arrow[1] * step });
      setGesture({ input: 'keyboard', anchor: gesture?.anchor ?? null, current: gesture ? next : current });
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (!gesture) {
        setGesture({ input: 'keyboard', anchor: null, current });
      } else if (tool === 'note') {
        placeNote(current);
        setGesture(null);
      } else if (!gesture.anchor) {
        setGesture({ ...gesture, anchor: current });
      } else if (placeArea(gesture.anchor, current)) {
        setGesture(null);
      }
    } else if (event.key === 'Escape' && gesture) {
      setGesture(null);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const preview = tool === 'area' && gesture?.anchor ? rectFromCorners(gesture.anchor, gesture.current) : null;
  const crosshair = gesture?.input === 'keyboard' ? gesture.current : null;
  return (
    <div
      className={styles.drawing}
      data-testid="drawing-layer"
      data-tool={tool}
      role="application"
      tabIndex={0}
      aria-label={`Page ${pageNumber}. ${INSTRUCTIONS[tool]}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setGesture(null)}
      onKeyDown={handleKeyDown}
      onBlur={() => setGesture(null)}
    >
      {gesture && (
        <svg viewBox={`0 0 ${viewport.width} ${viewport.height}`} preserveAspectRatio="none" aria-hidden="true">
          {preview && (
            <rect
              data-testid="area-preview"
              {...preview}
              fill={MARK_COLORS[color].fill}
              fillOpacity={0.25}
              stroke={MARK_COLORS[color].edge}
              strokeWidth={1.5}
              strokeDasharray="5 3"
            />
          )}
          {crosshair && (
            <path
              data-testid="crosshair"
              className={styles.crosshair}
              d={`M${crosshair.x - 12} ${crosshair.y}h24M${crosshair.x} ${crosshair.y - 12}v24`}
            />
          )}
        </svg>
      )}
    </div>
  );
}
