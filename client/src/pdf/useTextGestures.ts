import { useEffect, useEffectEvent, useRef, type PointerEvent } from 'react';
import styles from './PdfPageView.module.css';
import { hasTextSelection } from './textSelection';
import type { RenderedTextLayer } from './usePageRendering';

/** A pointer that moves less than this between press and release has clicked, not dragged. */
const CLICK_DISTANCE = 4;
/** How long a double click waits for a third one, which selects the whole line instead. */
const MULTI_CLICK_DELAY = 350;

/**
 * Follows the browser's own text selection on the page. `onTextSelected` runs once a mouse or
 * pen has finished selecting. On touch screens the selection handles belong to the system and
 * send no such event, so there the selection is only reported through `onTextSelectionChange`.
 */
export function useTextGestures({
  textLayer,
  onTextSelected,
  onTextSelectionChange,
}: {
  textLayer: RenderedTextLayer | null | undefined;
  onTextSelected: (() => void) | null;
  onTextSelectionChange: ((hasSelection: boolean) => void) | undefined;
}) {
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  const isPressed = useRef(false);
  const pendingClick = useRef<number | undefined>(undefined);
  const finishSelection = useEffectEvent(() => onTextSelected?.());
  const reportSelection = useEffectEvent((hasSelection: boolean) => onTextSelectionChange?.(hasSelection));

  const isClick = ({ clientX, clientY }: { clientX: number; clientY: number }): boolean => {
    const start = pressedAt.current;
    return !start || Math.hypot(clientX - start.x, clientY - start.y) < CLICK_DISTANCE;
  };

  useEffect(() => {
    const layer = textLayer?.element;
    if (!layer) return;
    const selectingClass = styles.selecting ?? '';
    let hadSelection = false;

    const release = () => {
      isPressed.current = false;
      layer.classList.remove(selectingClass);
    };
    const handlePointerUp = (event: globalThis.PointerEvent) => {
      if (!isPressed.current) return;
      release();
      const start = pressedAt.current;
      const moved = start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= CLICK_DISTANCE;
      if (moved) finishSelection();
      else pendingClick.current = window.setTimeout(() => finishSelection(), MULTI_CLICK_DELAY);
    };
    const handleSelectionChange = () => {
      const hasSelection = hasTextSelection(layer);
      if (hasSelection !== hadSelection) reportSelection(hasSelection);
      hadSelection = hasSelection;
    };

    // On the document, because a drag that starts on the page may end anywhere.
    document.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('pointercancel', release);
    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('blur', release);
    return () => {
      document.removeEventListener('pointerup', handlePointerUp);
      document.removeEventListener('pointercancel', release);
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('blur', release);
      window.clearTimeout(pendingClick.current);
      if (hadSelection) reportSelection(false);
    };
  }, [textLayer]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    window.clearTimeout(pendingClick.current);
    pressedAt.current = { x: event.clientX, y: event.clientY };
    if (event.button !== 0 || !textLayer) return;
    isPressed.current = true;
    textLayer.element.classList.add(styles.selecting ?? '');
  };

  return { onPointerDown, isClick };
}
