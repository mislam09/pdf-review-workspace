import { useEffect, useEffectEvent, useRef, type MouseEvent, type PointerEvent } from 'react';
import styles from './PdfPageView.module.css';
import { hasTextSelection, nearestTextPosition, type TextPosition } from './textSelection';
import type { RenderedTextLayer } from './usePageRendering';

/** A pointer that moves less than this between press and release has clicked, not dragged. */
const CLICK_DISTANCE = 4;
/** How long a double click waits for a third one, which selects the whole line instead. */
const MULTI_CLICK_DELAY = 350;

type PointerPlace = Pick<globalThis.PointerEvent, 'target' | 'clientX' | 'clientY'>;

interface Press {
  readonly x: number;
  readonly y: number;
  /** Where the selection starts if the press was beside the text; null if the browser decides. */
  readonly anchor: TextPosition | null;
}

/**
 * Follows the selection of text on the page. The browser does the selecting while the pointer
 * is on text. Beside it, in margins, between lines and outside the page, a browser would lose
 * the selection or extend it to the whole page, so there the nearest text is used instead.
 *
 * `onTextSelected` runs once a mouse or pen has finished selecting. On touch screens the
 * selection handles belong to the system and send no such event, so there the selection is
 * only reported through `onTextSelectionChange`.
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
  /** The last press, kept after its release for the click event that follows. */
  const press = useRef<Press | null>(null);
  const isPressed = useRef(false);
  const pendingClick = useRef<number | undefined>(undefined);
  const finishSelection = useEffectEvent(() => onTextSelected?.());
  const reportSelection = useEffectEvent((hasSelection: boolean) => onTextSelectionChange?.(hasSelection));

  const hasMoved = ({ clientX, clientY }: { clientX: number; clientY: number }): boolean => {
    const start = press.current;
    return start !== null && Math.hypot(clientX - start.x, clientY - start.y) >= CLICK_DISTANCE;
  };

  const extendToNearestText = (event: globalThis.PointerEvent) => {
    const anchor = press.current?.anchor;
    if (!textLayer || (!anchor && isOnText(event, textLayer))) return;
    const focus = nearestTextPosition(textLayer, event.clientX, event.clientY);
    const selection = document.getSelection();
    if (!focus || !selection) return;
    if (anchor) selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    else if (selection.rangeCount > 0) selection.extend(focus.node, focus.offset);
  };

  const release = () => {
    isPressed.current = false;
    document.documentElement.classList.remove(styles.selecting ?? '');
  };

  const handlePointerMove = useEffectEvent((event: globalThis.PointerEvent) => {
    if (isPressed.current) extendToNearestText(event);
  });
  const handlePointerUp = useEffectEvent((event: globalThis.PointerEvent) => {
    if (!isPressed.current) return;
    extendToNearestText(event);
    release();
    if (hasMoved(event)) finishSelection();
    else pendingClick.current = window.setTimeout(() => finishSelection(), MULTI_CLICK_DELAY);
  });
  const cancelOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (!isPressed.current || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    release();
    document.getSelection()?.removeAllRanges();
  });
  const stopFollowing = useEffectEvent(release);

  useEffect(() => {
    const layer = textLayer?.element;
    if (!layer) return;
    let hadSelection = false;
    const handleSelectionChange = () => {
      const hasSelection = hasTextSelection(layer);
      if (hasSelection !== hadSelection) reportSelection(hasSelection);
      hadSelection = hasSelection;
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    // On the document, because a drag that starts on the page may lead and end anywhere.
    document.addEventListener('pointermove', (event) => handlePointerMove(event), { signal });
    document.addEventListener('pointerup', (event) => handlePointerUp(event), { signal });
    document.addEventListener('pointercancel', () => stopFollowing(), { signal });
    // On macOS a click with Control held opens the menu, and no release follows.
    document.addEventListener('contextmenu', () => stopFollowing(), { signal });
    document.addEventListener('selectionchange', handleSelectionChange, { signal });
    // A press that rests for a moment on selected text would drag that text and end the selecting.
    document.addEventListener('dragstart', (event) => isPressed.current && event.preventDefault(), { signal });
    window.addEventListener('blur', () => stopFollowing(), { signal });
    window.addEventListener('keydown', (event) => cancelOnEscape(event), { signal, capture: true });
    return () => {
      listeners.abort();
      stopFollowing();
      window.clearTimeout(pendingClick.current);
      if (hadSelection) reportSelection(false);
    };
  }, [textLayer]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    window.clearTimeout(pendingClick.current);
    const { clientX: x, clientY: y, shiftKey } = event;
    press.current = { x, y, anchor: null };
    if (event.button !== 0 || event.pointerType === 'touch' || !textLayer) return;
    isPressed.current = true;
    document.documentElement.classList.add(styles.selecting ?? '');
    if (shiftKey) return;
    // On text that is selected already, the browser would otherwise not start a new selection.
    document.getSelection()?.removeAllRanges();
    if (isOnText(event, textLayer)) return;
    const anchor = nearestTextPosition(textLayer, x, y);
    press.current = { x, y, anchor };
    if (anchor) document.getSelection()?.collapse(anchor.node, anchor.offset);
  };

  /**
   * Tells a click meant for a mark from one that selects text: the end of a drag, the second
   * click on a word, the third on a line, or one that extends a selection with Shift.
   */
  const isPlainClick = (event: MouseEvent<HTMLElement>): boolean => {
    if (hasMoved(event) || event.detail > 1 || event.shiftKey) return false;
    // An unsteady hand may have selected a letter.
    document.getSelection()?.removeAllRanges();
    return true;
  };

  return { onPointerDown, isPlainClick };
}

/**
 * Whether the pointer is on a run of text and not on the empty space around it. Browsers also
 * report a run up to a pixel beside its edge. Chrome then loses the start of the selection, so
 * that place counts as empty.
 */
function isOnText({ target, clientX: x, clientY: y }: PointerPlace, { element }: RenderedTextLayer): boolean {
  if (!(target instanceof Element) || target === element || !element.contains(target)) return false;
  const { left, top, right, bottom } = target.getBoundingClientRect();
  return x >= left && x <= right && y >= top && y <= bottom;
}
