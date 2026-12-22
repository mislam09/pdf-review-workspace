import type { Fixture, FixturePage } from './pdf';

export type Point = readonly [x: number, y: number];
export type TextItem = FixturePage['items'][number];

/**
 * Where a point in PDF user space appears on the displayed page, as fractions of its width
 * and height from the top left corner. Written from the PDF specification, independently of
 * the application's own conversion code, so that both cannot be wrong in the same way.
 */
export function toDisplayed({ cropBox, rotate }: FixturePage, [x, y]: Point): Point {
  const [x0, y0, x1, y1] = cropBox;
  const across = (x - x0) / (x1 - x0);
  const up = (y - y0) / (y1 - y0);
  switch (rotate) {
    case 0:
      return [across, 1 - up];
    case 90:
      return [up, across];
    case 180:
      return [1 - across, up];
    case 270:
      return [1 - up, 1 - across];
  }
}

/** A point on a line of text: `along` runs from its first to its last letter, `above` is in font sizes over the baseline. */
export function onText(item: TextItem, along: number, above = 0.3): Point {
  const angle = (item.rotate * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const forward = item.width * along;
  const upward = item.size * above;
  return [item.x + cos * forward - sin * upward, item.y + sin * forward + cos * upward];
}

/** The same as onText, but with a distance in points instead of a fraction of the text. */
export function besideText(item: TextItem, points: number, above = 0.3): Point {
  return onText(item, points / item.width, above);
}

export function fixturePage(fixture: Fixture | undefined, pageIndex: number): FixturePage {
  const page = fixture?.pages?.[pageIndex];
  if (!page) throw new Error(`The fixture has no known page ${pageIndex}.`);
  return page;
}

export function textItem(page: FixturePage, index: number): TextItem {
  const item = page.items[index];
  if (!item) throw new Error(`The fixture page has no text item ${index}.`);
  return item;
}
