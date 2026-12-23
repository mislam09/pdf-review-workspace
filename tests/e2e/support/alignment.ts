import { expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { besideText, onText, toDisplayed, type Point, type TextItem } from './geometry';
import type { FixturePage, RenderedPage } from './pdf';
import type { Viewer } from './viewer';

/** How far the edge of a mark may be from the text it covers, in PDF points. */
export const TOLERANCE = 2;

type Rgb = [red: number, green: number, blue: number];
export type Colorful = (point: Point) => Rgb;

/** Reads colors from a page rendered by PDFium, addressed in user space. */
export function onRenderedPage(fixture: FixturePage, page: RenderedPage): Colorful {
  return (point) => {
    const [across, down] = toDisplayed(fixture, point);
    return page.pixel(across * page.width, down * page.height);
  };
}

/** Reads colors from what the browser shows. The whole page has to be visible, as with "Fit page". */
export async function onScreen(viewer: Viewer, fixture: FixturePage): Promise<Colorful> {
  const image = PNG.sync.read(await viewer.paper.screenshot());
  return (point) => {
    const [across, down] = toDisplayed(fixture, point);
    const offset = (Math.floor(down * image.height) * image.width + Math.floor(across * image.width)) * 4;
    return [image.data[offset] ?? 0, image.data[offset + 1] ?? 0, image.data[offset + 2] ?? 0];
  };
}

const isYellowish = ([red, green, blue]: Rgb) => red - blue > 25 && green - blue > 15;
const isWhite = (color: Rgb) => color.every((component) => component > 245);

/**
 * Heights over the baseline, in font sizes: just below it, and just above the lowercase letters.
 * Both are mostly paper. A pixel is almost as high as a band, so each has several samples.
 */
const BANDS = { 'below the letters': [-0.15, -0.1, -0.05], 'above the letters': [0.65, 0.7, 0.75] };

/**
 * Checks a yellow highlight against the known position of the text. A mark that is a few
 * points too high or too low misses one of the bands. Samples through the letters would
 * instead depend on how each platform draws them.
 */
export function expectYellowOver(colorAt: Colorful, items: readonly TextItem[]): void {
  for (const item of items) {
    for (const [band, heights] of Object.entries(BANDS)) {
      const columns = Array.from({ length: 60 }, (_, index) => (index + 0.5) / 60);
      const tinted = columns.filter((along) => heights.some((above) => isYellowish(colorAt(onText(item, along, above)))));
      expect(tinted.length, `tinted samples ${band} of "${item.text}"`).toBeGreaterThan(48);
    }
    // Under the first letter, inside the tolerance. Single points can hit ink or the blended edge.
    const start = [0.5, 1, 1.5, 2].map((points) => colorAt(besideText(item, points, -0.1)));
    expect(start.some(isYellowish), `tint at the start of "${item.text}"`).toBe(true);
  }
}

/**
 * Checks an exported area against the page before the export: everything inside its edges has
 * changed, and nothing outside. Its number is above the upper left corner, which is left out.
 */
export function expectAreaBetween(before: Colorful, after: Colorful, [left, top]: Point, [right, bottom]: Point): void {
  const isChanged = (x: number, y: number) => before([x, y]).join() !== after([x, y]).join();
  const reach = TOLERANCE + 1;
  for (const part of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
    const [x, y] = [left + (right - left) * part, bottom + (top - bottom) * part];
    const inside = [isChanged(left + reach, y), isChanged(right - reach, y), isChanged(x, top - reach), isChanged(x, bottom + reach)];
    const outside = [isChanged(left - reach, y), isChanged(right + reach, y), isChanged(x, top + reach), isChanged(x, bottom - reach)];
    expect({ inside, outside }, `edges of the area at ${Math.round(part * 100)} %`).toEqual({
      inside: [true, true, true, true],
      outside: [false, false, false, false],
    });
  }
}

export function expectNoTintAround(colorAt: Colorful, first: TextItem, last: TextItem): void {
  const outside: Point[] = [
    besideText(first, -TOLERANCE - 1),
    besideText(last, last.width + TOLERANCE + 1),
    onText(last, 0.5, -0.9),
  ];
  for (const point of outside) expect(isWhite(colorAt(point)), `paper at ${point.join(', ')}`).toBe(true);
}
