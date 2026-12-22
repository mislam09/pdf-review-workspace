/** 100% shows a page at its printed size, as other PDF viewers do: a point is 1/72 inch, a CSS pixel 1/96. */
const CSS_PIXELS_PER_POINT = 96 / 72;

export const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400] as const;
const MAX_PERCENT = 400;

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * How the zoom is chosen. The fitting modes are kept as such, not as the percentage they
 * give at the moment, because pages differ in size and the window can change.
 */
export type ZoomMode =
  /** Printed size, or less where the page is wider than the view. */
  | { readonly kind: 'readable' }
  | { readonly kind: 'fit-width' }
  | { readonly kind: 'fit-page' }
  | { readonly kind: 'fixed'; readonly percent: number };

/** `page` is in points and `view` in CSS pixels. Fitted values are not rounded. */
export function zoomPercent(mode: ZoomMode, page: Size, view: Size): number {
  if (mode.kind === 'fixed') return mode.percent;
  const toWidth = (view.width / page.width / CSS_PIXELS_PER_POINT) * 100;
  const toHeight = (view.height / page.height / CSS_PIXELS_PER_POINT) * 100;
  switch (mode.kind) {
    case 'readable':
      return Math.min(100, toWidth);
    case 'fit-width':
      return Math.min(MAX_PERCENT, toWidth);
    case 'fit-page':
      return Math.min(MAX_PERCENT, toWidth, toHeight);
  }
}

/** CSS pixels per point, the unit PdfPageView works with. */
export const toScale = (percent: number): number => (percent / 100) * CSS_PIXELS_PER_POINT;

/** A step has to change the percentage that is shown, so values that round to it are skipped. */
export function nextZoomStep(percent: number): number | null {
  return ZOOM_STEPS.find((step) => step > Math.round(percent)) ?? null;
}

export function previousZoomStep(percent: number): number | null {
  return ZOOM_STEPS.findLast((step) => step < Math.round(percent)) ?? null;
}
