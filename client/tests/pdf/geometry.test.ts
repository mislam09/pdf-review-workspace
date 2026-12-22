import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LIMITS, type AnnotationShape, type Quad } from '../../src/domain/model';
import { openPdf, type PdfHandle } from '../../src/pdf/engine';
import {
  cssPointToPdf,
  cssRectToQuad,
  hitTestMarks,
  isPointInQuad,
  isShapeOnPage,
  normalizeRotation,
  pdfPointToCss,
  quadCorners,
  quadToCssPolygon,
  readerAxes,
  rectFromCorners,
  textBoxesToQuads,
  visiblePageBox,
  type PageBox,
  type PageViewportLike,
  type TextBox,
} from '../../src/pdf/geometry';
import { displayedAt, fixture, knownPages } from './fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

const FILES = ['text-mixed-sizes.pdf', 'rotated-cropped.pdf', 'image-only.pdf'];
const ZOOMS = [0.5, 1, 1.37, 3];

/** A page of A4-like proportions without rotation, for cases where the viewport is incidental. */
const plainPage: PageViewportLike = {
  width: 600,
  height: 800,
  convertToPdfPoint: (x, y) => [x, 800 - y],
  convertToViewportPoint: (x, y) => [x, 800 - y],
};

function expectClose(actual: readonly number[], expected: readonly number[], tolerance: number) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => expect(Math.abs(value - (expected[index] as number))).toBeLessThanOrEqual(tolerance));
}

describe.each(FILES)('conversions on %s', (name) => {
  let pdf: PdfHandle;
  const pages = knownPages(name);

  beforeAll(async () => {
    pdf = await openPdf(fixture(name));
  });
  afterAll(() => pdf.destroy());

  const cases = pages.flatMap((page, pageIndex) => ZOOMS.map((zoom) => ({ page, pageIndex, zoom })));

  it.each(cases)('page $pageIndex (rotation $page.rotate) at zoom $zoom', async ({ page, pageIndex, zoom }) => {
    const viewport = (await pdf.getPage(pageIndex)).getViewport({ scale: zoom });
    const [x0, y0, x1, y1] = page.cropBox;
    const turned = page.rotate % 180 !== 0;
    expect(viewport.width).toBeCloseTo((turned ? y1 - y0 : x1 - x0) * zoom, 6);
    expect(viewport.height).toBeCloseTo((turned ? x1 - x0 : y1 - y0) * zoom, 6);

    for (const item of page.items) {
      const css = pdfPointToCss(viewport, [item.x, item.y]);
      const expected = displayedAt(page, [item.x, item.y], zoom);
      expectClose([css.x, css.y], [expected.x, expected.y], 1e-6);
      expectClose(cssPointToPdf(viewport, css), [item.x, item.y], 0.0005 + 1e-9);

      // The fixture's text reads upright on every page, so its box is an ordinary CSS rectangle.
      const quad = cssRectToQuad(viewport, {
        x: css.x,
        y: css.y - item.size * zoom,
        width: item.width * zoom,
        height: item.size * zoom,
      });
      const radians = (item.rotate * Math.PI) / 180;
      const along = [Math.cos(radians), Math.sin(radians)] as const;
      const [topLeft, topRight, bottomRight, bottomLeft] = quadCorners(quad as Quad);
      expectClose(bottomLeft, [item.x, item.y], 0.001);
      expectClose(bottomRight, [item.x + item.width * along[0], item.y + item.width * along[1]], 0.001);
      expectClose(topLeft, [item.x - item.size * along[1], item.y + item.size * along[0]], 0.001);
      expectClose(topRight, [bottomRight[0] - item.size * along[1], bottomRight[1] + item.size * along[0]], 0.002);
      expect(isShapeOnPage({ kind: 'area', geometry: { quad: quad as Quad } }, page.cropBox)).toBe(true);
    }
  });

  it.each(cases)('round trip on page $pageIndex at zoom $zoom', async ({ pageIndex, zoom }) => {
    const viewport = (await pdf.getPage(pageIndex)).getViewport({ scale: zoom });
    const rect = { x: viewport.width * 0.21, y: viewport.height * 0.33, width: viewport.width * 0.4, height: 17.3 };
    const polygon = quadToCssPolygon(viewport, cssRectToQuad(viewport, rect) as Quad);
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    expectClose(
      polygon.flatMap(({ x, y }) => [x, y]),
      [rect.x, rect.y, right, rect.y, right, bottom, rect.x, bottom],
      0.0005 * zoom + 1e-6,
    );
  });
});

describe('rectangles', () => {
  it('normalizes a drag in any direction', () => {
    const expected = { x: 10, y: 20, width: 30, height: 40 };
    expect(rectFromCorners({ x: 10, y: 20 }, { x: 40, y: 60 })).toEqual(expected);
    expect(rectFromCorners({ x: 40, y: 60 }, { x: 10, y: 20 })).toEqual(expected);
    expect(cssRectToQuad(plainPage, { x: 40, y: 60, width: -30, height: -40 })).toEqual(cssRectToQuad(plainPage, expected));
  });

  it('clamps to the page', () => {
    expect(cssPointToPdf(plainPage, { x: -50, y: 900 })).toEqual([0, 0]);
    expect(cssRectToQuad(plainPage, { x: 550, y: -20, width: 500, height: 120 })).toEqual([550, 800, 600, 800, 600, 700, 550, 700]);
  });

  it('rejects shapes with no usable size, including ones entirely off the page', () => {
    expect(cssRectToQuad(plainPage, { x: 10, y: 10, width: 100, height: 0.2 })).toBeNull();
    expect(cssRectToQuad(plainPage, { x: 700, y: 10, width: 100, height: 100 })).toBeNull();
    expect(cssRectToQuad(plainPage, { x: Number.NaN, y: 10, width: 100, height: 100 })).toBeNull();
    expect(cssRectToQuad(plainPage, { x: 10, y: 10, width: LIMITS.minQuadSide, height: LIMITS.minQuadSide })).not.toBeNull();
  });
});

describe('textBoxesToQuads', () => {
  const box = (x: number, y: number, width: number, height = 10, angle = 0): TextBox => ({ x, y, width, height, angle });
  /** Result as [left, top, right, bottom] in CSS pixels, which is easier to read than corners. */
  const merge = (...boxes: TextBox[]) =>
    textBoxesToQuads(plainPage, boxes).map((quad) => {
      const polygon = quadToCssPolygon(plainPage, quad);
      return [polygon[0]?.x, polygon[0]?.y, polygon[2]?.x, polygon[2]?.y];
    });

  it('joins fragments of one line and keeps lines apart', () => {
    expect(merge(box(50, 100, 40), box(93, 100, 60), box(50, 114, 80), box(130, 114, 5))).toEqual([
      [50, 100, 153, 110],
      [50, 114, 135, 124],
    ]);
  });

  it('keeps lines apart even when their boxes overlap a little', () => {
    expect(merge(box(50, 100, 100, 12), box(50, 109, 100, 12))).toHaveLength(2);
  });

  it('keeps columns apart and preserves reading order', () => {
    const left = [box(50, 100, 200), box(50, 112, 200)];
    const right = [box(270, 100, 200), box(270, 112, 200)];
    expect(merge(...left, ...right)).toEqual([
      [50, 100, 250, 110],
      [50, 112, 250, 122],
      [270, 100, 470, 110],
      [270, 112, 470, 122],
    ]);
  });

  it('keeps a justified line whole although its gaps are as wide as a gutter', () => {
    const left = [box(50, 100, 30), box(95, 100, 40), box(150, 100, 50), box(50, 112, 150)];
    const right = [box(215, 100, 60), box(290, 100, 60)];
    const expected = [
      [50, 100, 200, 110],
      [50, 112, 200, 122],
      [215, 100, 350, 110],
    ];
    expect(merge(...left, ...right)).toEqual(expected);
    // PDF.js may list the words of a right-to-left line from either end.
    const [first, second, third, ...rest] = left;
    expect(merge(third as TextBox, second as TextBox, first as TextBox, ...rest, ...right)).toEqual(expected);
  });

  it('keeps the cells of a table row apart', () => {
    expect(merge(box(50, 100, 20), box(110, 100, 20), box(170, 100, 20))).toHaveLength(3);
  });

  it('includes superscripts in their line', () => {
    // Six-point digit raised by about a third of the ten-point text beside it.
    expect(merge(box(50, 100, 40), box(90, 98, 5, 6), box(96, 100, 40))).toEqual([[50, 98, 136, 110]]);
    // A footnote mark less than half as tall as the text.
    expect(merge(box(50, 100, 40), box(90, 100, 3, 4), box(94, 100, 40))).toEqual([[50, 100, 134, 110]]);
  });

  it('does not let a drop cap swallow the lines beside it', () => {
    expect(merge(box(50, 100, 25, 34), box(78, 100, 100), box(78, 112, 100), box(78, 124, 100))).toHaveLength(4);
  });

  it('drops empty, duplicate and nested boxes', () => {
    expect(merge(box(50, 100, 80), box(50, 100, 80), box(60, 102, 20, 6), box(90, 100, 0), box(90, 100, 20, 0))).toEqual([
      [50, 100, 130, 110],
    ]);
    expect(merge(box(Number.NaN, 100, 80))).toEqual([]);
    expect(merge()).toEqual([]);
  });

  it('merges vertical text along its own direction', () => {
    // Reads downwards: the text's top-left is the displayed top-right corner of its box.
    const quads = textBoxesToQuads(plainPage, [box(110, 50, 40, 10, 90), box(110, 92, 60, 10, 90), box(96, 50, 40, 10, 90)]);
    expect(quads).toEqual([
      [100, 750, 110, 750, 110, 648, 100, 648],
      [86, 750, 96, 750, 96, 710, 86, 710],
    ]);
  });

  it('keeps the slope of diagonal text', () => {
    const [quad] = textBoxesToQuads(plainPage, [box(100, 300, 100, 20, -45)]);
    const [topLeft, topRight, , bottomLeft] = quadCorners(quad as Quad);
    const diagonal = 100 / Math.SQRT2;
    expectClose(topLeft, [100, 500], 0.001);
    expectClose(topRight, [100 + diagonal, 500 + diagonal], 0.001);
    expectClose(bottomLeft, [100 + 20 / Math.SQRT2, 500 - 20 / Math.SQRT2], 0.001);
  });

  it('never returns more quads than a highlight may have', () => {
    const boxes = Array.from({ length: LIMITS.maxQuadsPerHighlight + 50 }, (_, line) => box(10, line * 3, 100, 2));
    expect(merge(...boxes)).toHaveLength(LIMITS.maxQuadsPerHighlight);
  });
});

describe('hit testing', () => {
  const upright: Quad = [100, 200, 200, 200, 200, 180, 100, 180];
  const diamond: Quad = [100, 150, 150, 100, 100, 50, 50, 100];

  it('decides by the actual outline, whichever way the corners wind', () => {
    expect(isPointInQuad([150, 190], upright)).toBe(true);
    expect(isPointInQuad([100, 200], upright)).toBe(true);
    expect(isPointInQuad([150, 201], upright)).toBe(false);
    expect(isPointInQuad([100, 100], diamond)).toBe(true);
    // Inside the diamond's bounding box but outside the diamond.
    expect(isPointInQuad([60, 140], diamond)).toBe(false);
    const [a, b, c, d] = quadCorners(diamond);
    expect(isPointInQuad([100, 100], [...d, ...c, ...b, ...a] as unknown as Quad)).toBe(true);
  });

  const area = { id: 'area', kind: 'area', geometry: { quad: [50, 300, 400, 300, 400, 50, 50, 50] } } as const;
  const highlight = { id: 'highlight', kind: 'highlight', geometry: { quads: [upright] } } as const;
  const note = { id: 'note', kind: 'note', geometry: { point: [150, 190] } } as const;

  it('prefers a pin, then the smallest shape under the pointer', () => {
    const marks = [area, highlight, note];
    expect(hitTestMarks(marks, [155, 190], 9)?.id).toBe('note');
    expect(hitTestMarks(marks, [180, 190], 9)?.id).toBe('highlight');
    expect(hitTestMarks(marks, [300, 100], 9)?.id).toBe('area');
    expect(hitTestMarks(marks, [500, 500], 9)).toBeNull();
  });

  it('picks the closer of two overlapping pins', () => {
    const other = { id: 'other', kind: 'note', geometry: { point: [160, 190] } } as const;
    expect(hitTestMarks([note, other], [158, 190], 9)?.id).toBe('other');
    expect(hitTestMarks([other, note], [152, 190], 9)?.id).toBe('note');
  });
});

describe('page rules', () => {
  const page: PageBox = [-100, -50, 400, 450];

  it('accepts shapes on the page within the shared tolerance', () => {
    const note = (x: number, y: number): AnnotationShape => ({ kind: 'note', geometry: { point: [x, y] } });
    expect(isShapeOnPage(note(-100, 450), page)).toBe(true);
    expect(isShapeOnPage(note(-101, 450), page)).toBe(true);
    expect(isShapeOnPage(note(-101.01, 450), page)).toBe(false);
    expect(isShapeOnPage(note(0, Number.POSITIVE_INFINITY), page)).toBe(false);
    expect(isShapeOnPage({ kind: 'highlight', geometry: { quads: [] } }, page)).toBe(false);
    expect(isShapeOnPage({ kind: 'area', geometry: { quad: [0, 1, 50, 1, 50, 0.6, 0, 0.6] } }, page)).toBe(false);
  });

  it('normalizes rotation the way PDF readers do', () => {
    expect([0, 90, 360, 450, -90, 45].map(normalizeRotation)).toEqual([0, 90, 0, 90, 270, 0]);
  });

  it('limits the crop box to the media box and ignores a crop box outside it', () => {
    expect(visiblePageBox([0, 0, 612, 792], [50, 70, 700, 730])).toEqual([50, 70, 612, 730]);
    expect(visiblePageBox([0, 0, 612, 792], null)).toEqual([0, 0, 612, 792]);
    expect(visiblePageBox([0, 0, 612, 792], [700, 0, 800, 100])).toEqual([0, 0, 612, 792]);
  });

  it('gives reader axes that agree with the PDF.js viewport on every rotation', async () => {
    const pdf = await openPdf(fixture('rotated-cropped.pdf'));
    for (let pageIndex = 0; pageIndex < pdf.pageCount; pageIndex++) {
      const viewport = (await pdf.getPage(pageIndex)).getViewport({ scale: 1 });
      const { right, up } = readerAxes(viewport.rotation);
      const origin = pdfPointToCss(viewport, [200, 200]);
      const toRight = pdfPointToCss(viewport, [200 + right[0], 200 + right[1]]);
      const above = pdfPointToCss(viewport, [200 + up[0], 200 + up[1]]);
      expectClose([toRight.x - origin.x, toRight.y - origin.y, above.x - origin.x, above.y - origin.y], [1, 0, 0, -1], 1e-9);
    }
    await pdf.destroy();
  });
});
