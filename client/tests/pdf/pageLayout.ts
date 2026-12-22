/**
 * Gives jsdom, which computes no layout, the few measurements that a page needs. Text-layer
 * elements lie where PDF.js put them, and every character is half as wide as it is high.
 */
import { vi } from 'vitest';

/** Position of the page in the window, so that window and page coordinates cannot be mixed up unnoticed. */
export const PAGE_ORIGIN = { x: 100, y: 50 };

const pageOf = (element: Element) => element.closest<HTMLElement>('[data-testid="pdf-page"]');

function boxOf(element: Element): DOMRect {
  const page = pageOf(element);
  if (!page) return new DOMRect();
  const length = (name: string) => Number.parseFloat(page.style.getPropertyValue(name));
  const [width, height] = [length('--page-width'), length('--page-height')];
  if (!(element instanceof HTMLSpanElement)) return new DOMRect(PAGE_ORIGIN.x, PAGE_ORIGIN.y, width, height);
  const fontHeight = Number.parseFloat(element.style.getPropertyValue('--font-height')) * length('--total-scale-factor');
  return new DOMRect(
    PAGE_ORIGIN.x + (Number.parseFloat(element.style.left) / 100) * width,
    PAGE_ORIGIN.y + (Number.parseFloat(element.style.top) / 100) * height,
    (element.textContent.length * fontHeight) / 2,
    fontHeight,
  );
}

function rangeRects(this: Range): DOMRect[] {
  const parent = this.startContainer.parentElement;
  if (!parent || this.startContainer !== this.endContainer) throw new Error('Only ranges inside one text node are measured');
  const box = boxOf(parent);
  const character = box.height / 2;
  return [new DOMRect(box.x + this.startOffset * character, box.y, (this.endOffset - this.startOffset) * character, box.height)];
}

function caretPositionFromPoint(x: number, y: number) {
  for (const span of document.querySelectorAll('[data-testid="pdf-page"] span')) {
    const box = boxOf(span);
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
    return { offsetNode: span.firstChild, offset: Math.round((x - box.left) / (box.height / 2)) };
  }
  return null;
}

export function installPageLayout(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return boxOf(this);
  });
  Object.assign(Range.prototype, { getClientRects: rangeRects });
  Object.assign(document, { caretPositionFromPoint });
  Object.assign(window, { matchMedia: () => new EventTarget() });
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // PDF.js measures text on a canvas to fit the width of its elements.
  const metrics = { width: 100, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 };
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement) {
      return { canvas: this, measureText: () => metrics };
    },
  });
}
