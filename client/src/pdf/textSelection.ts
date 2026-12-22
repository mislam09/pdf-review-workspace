import { LIMITS } from '../domain/model';
import { rotatePoint, type TextBox } from './geometry';
import { clientToPage, type PageFrame } from './pageFrame';
import { joinLines } from './textFlow';
import type { RenderedTextLayer } from './usePageRendering';

/** Part of the text of one text-layer element. */
export interface TextSlice {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

/** Whether the browser's selection reaches into the text layer. Cheap enough to call while it changes. */
export function hasTextSelection(layer: HTMLElement): boolean {
  const selection = document.getSelection();
  return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(layer);
}

/** The browser's selection as far as it lies in the text layer, or null when nothing in it is selected. */
export function selectedRange(layer: HTMLElement): Range | null {
  const range = hasTextSelection(layer) ? document.getSelection()?.getRangeAt(0).cloneRange() : null;
  if (!range) return null;
  if (!layer.contains(range.startContainer)) range.setStart(layer, 0);
  if (!layer.contains(range.endContainer)) range.setEnd(layer, layer.childNodes.length);
  return linesInRange(range, layer).some((line) => line.length > 0) ? range : null;
}

export interface TextPosition {
  readonly node: Node;
  readonly offset: number;
}

/**
 * The place in the text that a pointer beside it refers to: on the line at the pointer's
 * height, at the end nearest to it. Coordinates are those of pointer events. Returns null
 * when the page has no text or the place is not on screen.
 */
export function nearestTextPosition(
  { element, items, pageRotation }: RenderedTextLayer,
  x: number,
  y: number,
): TextPosition | null {
  let nearest: { box: DOMRect; toLine: number; alongLine: number } | null = null;
  for (const item of items) {
    if (!item.textContent.trim()) continue;
    const box = item.getBoundingClientRect();
    const across = Math.max(box.left - x, 0, x - box.right);
    const down = Math.max(box.top - y, 0, y - box.bottom);
    // Lines of sideways text stand next to each other instead of below each other.
    const isSideways = Math.abs(Math.sin((displayedAngle(item, pageRotation) * Math.PI) / 180)) > Math.SQRT1_2;
    const [toLine, alongLine] = isSideways ? [across, down] : [down, across];
    if (!nearest || toLine < nearest.toLine || (toLine === nearest.toLine && alongLine < nearest.alongLine)) {
      nearest = { box, toLine, alongLine };
    }
  }
  if (!nearest) return null;
  const { box } = nearest;
  const within = (value: number, start: number, end: number) => Math.max(start + 1, Math.min(value, end - 1));
  const caret = document.caretPositionFromPoint(within(x, box.left, box.right), within(y, box.top, box.bottom));
  return caret && element.contains(caret.offsetNode) ? { node: caret.offsetNode, offset: caret.offset } : null;
}

/** Collects the selected text, grouped into the lines that PDF.js found on the page. */
export function linesInRange(range: Range, layer: HTMLElement): TextSlice[][] {
  const lines: TextSlice[][] = [[]];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    if (node instanceof HTMLBRElement) {
      lines.push([]);
    } else if (node instanceof Text) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.data.length;
      if (end > start) lines.at(-1)?.push({ node, start, end });
    }
  }
  return lines;
}

/** Selected text as one line, shortened to what a mark may store. */
export function quoteFromLines(lines: readonly (readonly TextSlice[])[]): string | null {
  const text = joinLines(lines.map((line) => line.map(({ node, start, end }) => node.data.slice(start, end)).join('')));
  if (text === '') return null;
  if (text.length <= LIMITS.maxQuoteLength) return text;
  // Cutting between the halves of a surrogate pair would leave an invalid character behind.
  return `${text.slice(0, LIMITS.maxQuoteLength - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

/** Angle of a text-layer element on the displayed page: its own plus the page's, from -180 to 180. */
function displayedAngle(element: HTMLElement, pageRotation: number): number {
  const own = Number.parseFloat(element.style.getPropertyValue('--rotate')) || 0;
  const angle = (((own + pageRotation) % 360) + 360) % 360;
  // Tenths of a degree are enough, and let text that is meant to be level count as level.
  return Math.round((angle > 180 ? angle - 360 : angle) * 10) / 10;
}

/**
 * Measures where a piece of text is on the page. The height is that of the text element, which
 * is one em, and not that of the substitute font's glyphs, which varies between systems.
 */
export function measureText(frame: PageFrame, { node, start, end }: TextSlice): TextBox[] {
  const element = node.parentElement;
  // White space has a width of its own only by accident; the gaps are closed when lines merge.
  if (!element || node.data.slice(start, end).trim() === '') return [];
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);

  const angle = displayedAngle(element, frame.viewport.rotation);
  const previous = element.style.getPropertyValue('--rotate');
  // The browser reports only upright bounding boxes, which say little about slanted text.
  // Measuring the element while it is level and turning the result by hand gives exact corners.
  if (angle !== 0) element.style.setProperty('--rotate', `${-frame.viewport.rotation}deg`);
  const box = element.getBoundingClientRect();
  const rects = Array.from(range.getClientRects());
  if (angle !== 0) element.style.setProperty('--rotate', previous);

  const origin = clientToPage(frame, box.left, box.top);
  const corner = clientToPage(frame, box.right, box.bottom);
  return rects.map((rect) => {
    const left = clientToPage(frame, Math.max(rect.left, box.left), box.top).x;
    const right = clientToPage(frame, Math.min(rect.right, box.right), box.top).x;
    const offset = rotatePoint({ x: left - origin.x, y: 0 }, angle);
    return {
      x: origin.x + offset.x,
      y: origin.y + offset.y,
      width: right - left,
      height: corner.y - origin.y,
      angle,
    };
  });
}
