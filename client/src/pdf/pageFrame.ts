import type { PageViewport } from 'pdfjs-dist';
import type { CssPoint } from './geometry';

/** The element that shows a page, together with the viewport that describes its content. */
export interface PageFrame {
  readonly element: HTMLElement;
  readonly viewport: PageViewport;
}

/**
 * Converts a position in the browser window into CSS space on the page. Measuring the element
 * each time accounts for scrolling, for its size being rounded to whole device pixels, and
 * for any scaling applied to it from outside.
 */
export function clientToPage({ element, viewport }: PageFrame, clientX: number, clientY: number): CssPoint {
  const bounds = element.getBoundingClientRect();
  return {
    x: ((clientX - bounds.left) * viewport.width) / bounds.width,
    y: ((clientY - bounds.top) * viewport.height) / bounds.height,
  };
}

/** CSS pixels per user-space unit. PDF.js keeps a page's UserUnit apart from the scale. */
export const pixelsPerUnit = (viewport: PageViewport) => viewport.scale * viewport.userUnit;
