import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, StandardFonts, degrees } from 'pdf-lib';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it, vi } from 'vitest';
import type { AnnotationColor, PdfPoint, Quad } from '../../src/domain/model';
import { exportAnnotatedPdf } from '../../src/export/annotatedPdf';
import type { ExportMark } from '../../src/export/types';
import {
  AREA_OUTLINE_WIDTH,
  HIGHLIGHT_OPACITY,
  MARK_COLORS,
  NOTE_OUTLINE_WIDTH,
  NOTE_RADIUS,
  TAG_HEIGHT,
} from '../../src/pdf/markLayout';
import { openPdf, sha256Hex } from '../../src/pdf/engine';
import { displayedAt, fixture, knownPages, manifest, type KnownPage, type KnownText } from '../pdf/fixtures';
import { makeMark, noteAt } from './marks';
import { boundsOfColor, readWithPdfium, type RenderedPage } from './pdfium';

vi.mock('../../src/pdf/pdfjsAssets', () => import('../pdf/nodePdfjsAssets'));

const SCALE = 2;
/** Largest accepted distance between a mark's intended and rendered edges, in device pixels. */
const TOLERANCE = 1;

const EXPORTABLE = [
  'text-mixed-sizes.pdf',
  'rotated-cropped.pdf',
  'image-only.pdf',
  'pages-250.pdf',
  'active-content.pdf',
  'signature-field.pdf',
  'unfinished-content.pdf',
  'right-to-left.pdf',
  'dense-lines.pdf',
];

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
const tintOnWhite = (color: AnnotationColor) =>
  rgb(MARK_COLORS[color].fill).map((value) => Math.round(255 * (1 - HIGHLIGHT_OPACITY) + value * HIGHLIGHT_OPACITY)) as
    [number, number, number];

/** User-space corners of a box laid out along a piece of text, in reader order. */
function boxAlong(item: KnownText, left: number, bottom: number, width: number, height: number): Quad {
  const radians = (item.rotate * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const at = (u: number, v: number) => [item.x + u * cos - v * sin, item.y + u * sin + v * cos];
  return [
    ...at(left, bottom + height),
    ...at(left + width, bottom + height),
    ...at(left + width, bottom),
    ...at(left, bottom),
  ] as unknown as Quad;
}

/**
 * Pixel in the rendering that shows a user-space point, computed without the code under test.
 * The PDFium wrapper rounds pages down to whole points before scaling them, so the bitmap's
 * actual scale is taken from its size.
 */
function pixelAt(page: KnownPage, rendered: RenderedPage, point: PdfPoint) {
  const [x0, y0, x1, y1] = page.cropBox;
  const [width, height] = page.rotate % 180 === 0 ? [x1 - x0, y1 - y0] : [y1 - y0, x1 - x0];
  const { x, y } = displayedAt(page, point, 1);
  return { x: (x * rendered.width) / width, y: (y * rendered.height) / height };
}

/** Pixels that a quad should cover. */
function expectedBounds(page: KnownPage, rendered: RenderedPage, quad: Quad) {
  const corners = [0, 2, 4, 6].map((at) => pixelAt(page, rendered, [quad[at] as number, quad[at + 1] as number]));
  return {
    left: Math.min(...corners.map(({ x }) => x)),
    top: Math.min(...corners.map(({ y }) => y)),
    right: Math.max(...corners.map(({ x }) => x)),
    bottom: Math.max(...corners.map(({ y }) => y)),
  };
}

type Edges = ReturnType<typeof expectedBounds>;

function expectEdges(actual: Edges, expected: Edges, grownBy = 0) {
  expect(Math.abs(actual.left - (expected.left - grownBy))).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(actual.top - (expected.top - grownBy))).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(actual.right - (expected.right + grownBy))).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(actual.bottom - (expected.bottom + grownBy))).toBeLessThanOrEqual(TOLERANCE);
}

describe('every fixture that can be imported', () => {
  it.each(EXPORTABLE)('%s keeps its pages, text and original bytes', async (name) => {
    const original = fixture(name);
    const before = await readWithPdfium(original, 0.2);
    const marks = before.flatMap((_, pageIndex) => [
      noteAt(`note-${pageIndex}`, 120, 120, { pageIndex }),
      makeMark({ id: `area-${pageIndex}`, kind: 'area', geometry: { quad: [80, 150, 160, 150, 160, 90, 80, 90] }, pageIndex }),
    ]);

    const exported = await exportAnnotatedPdf(original, marks);
    const after = await readWithPdfium(exported, 0.2);

    expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));
    expect(after.map(({ size }) => size)).toEqual(before.map(({ size }) => size));
    expect(after).toHaveLength(manifest[name]?.pageCount as number);
    expect(await sha256Hex(original)).toBe(manifest[name]?.sha256);

    const [source, copy] = await Promise.all([PDFDocument.load(original), PDFDocument.load(exported)]);
    const boxes = (pdf: PDFDocument) =>
      pdf.getPages().map((page) => [page.getRotation().angle, page.getMediaBox(), page.getCropBox()]);
    expect(boxes(copy)).toEqual(boxes(source));
  });

  it('is reproducible and does not depend on the order of the marks', async () => {
    const original = fixture('rotated-cropped.pdf');
    const marks = [noteAt('b', 100, 100), noteAt('a', 150, 100), noteAt('c', 200, 200, { pageIndex: 2 })];
    const first = await exportAnnotatedPdf(original, marks);
    expect(await sha256Hex(await exportAnnotatedPdf(original, marks))).toBe(await sha256Hex(first));
    expect(await sha256Hex(await exportAnnotatedPdf(original, marks.toReversed()))).toBe(await sha256Hex(first));
  });

  it('refuses a mark on a page the document does not have', async () => {
    await expect(exportAnnotatedPdf(fixture('image-only.pdf'), [noteAt('a', 1, 1, { pageIndex: 1 })])).rejects.toThrow(
      'page 2, but the document has 1 page',
    );
  });
});

describe.each(['text-mixed-sizes.pdf', 'rotated-cropped.pdf'])('position of marks in %s', (name) => {
  const pages = knownPages(name);

  it.each(pages.map((page, pageIndex) => ({ page, pageIndex })))(
    `page $pageIndex, rotation $page.rotate: within ${TOLERANCE} px at scale ${SCALE}`,
    async ({ page, pageIndex }) => {
      const heading = page.items[0] as KnownText;
      const lines = [boxAlong(heading, -4, -4, heading.width + 8, heading.size + 6), boxAlong(heading, 0, -26, 60, 10)];
      const area = boxAlong(heading, 20, -170, 90.5, 50.25);
      const [, , , , noteX, noteY] = boxAlong(heading, 0, -110, 40, 1);
      const rendered = (
        await readWithPdfium(
          await exportAnnotatedPdf(fixture(name), [
            makeMark({ id: 'a', kind: 'highlight', geometry: { quads: lines }, color: 'yellow', pageIndex }),
            makeMark({ id: 'b', kind: 'area', geometry: { quad: area }, color: 'blue', pageIndex }),
            noteAt('c', noteX, noteY, { color: 'pink', pageIndex }),
          ]),
          SCALE,
        )
      )[pageIndex] as RenderedPage;

      const [first, second] = lines.map((line) => expectedBounds(page, rendered, line)) as [Edges, Edges];
      const tint = boundsOfColor(rendered, tintOnWhite('yellow'));
      expectEdges(tint, {
        left: first.left,
        top: first.top,
        right: first.right,
        bottom: second.bottom,
      });
      // Nothing is tinted between the two lines, so they are separate shapes and not one box.
      const between = Math.round((first.bottom + second.top) / 2);
      expect(rendered.pixel(Math.round(second.left + 10), between)).toEqual([255, 255, 255]);

      expectEdges(
        boundsOfColor(rendered, rgb(MARK_COLORS.blue.edge)),
        expectedBounds(page, rendered, area),
        (AREA_OUTLINE_WIDTH / 2) * SCALE,
      );

      const center = pixelAt(page, rendered, [noteX, noteY]);
      const radius = (NOTE_RADIUS - NOTE_OUTLINE_WIDTH / 2) * SCALE;
      expectEdges(
        boundsOfColor(rendered, rgb(MARK_COLORS.pink.fill)),
        { left: center.x, top: center.y, right: center.x, bottom: center.y },
        radius,
      );
    },
  );
});

describe('numbers', () => {
  /** Dark pixels around a point, as rows of characters, so a failure shows what was drawn. */
  function inkAround(page: RenderedPage, center: { x: number; y: number }, radius: number): string[] {
    const rows: string[] = [];
    for (let y = Math.round(center.y) - radius; y < Math.round(center.y) + radius; y++) {
      let row = '';
      for (let x = Math.round(center.x) - radius; x < Math.round(center.x) + radius; x++) {
        row += Math.max(...page.pixel(x, y)) < 110 ? '#' : '.';
      }
      rows.push(row);
    }
    return rows;
  }

  it('read upright on pages of every rotation', async () => {
    const pages = knownPages('rotated-cropped.pdf');
    const point: PdfPoint = [300, 300];
    const drawings: string[][] = [];
    for (const [pageIndex, page] of pages.slice(0, 4).entries()) {
      const marks = [noteAt('a', ...point, { pageIndex })];
      const rendered = await readWithPdfium(await exportAnnotatedPdf(fixture('rotated-cropped.pdf'), marks), 4);
      const image = rendered[pageIndex] as RenderedPage;
      drawings.push(inkAround(image, pixelAt(page, image, point), 24));
    }
    const upright = drawings[0] as string[];
    // The stem of the 1 stands on the baseline and its flag points up and to the left.
    expect(upright.filter((row) => row.includes('#')).length).toBeGreaterThan(30);
    for (const drawing of drawings.slice(1)) {
      const different = drawing.flatMap((row, y) => [...row].filter((pixel, x) => pixel !== upright[y]?.[x])).length;
      expect(different).toBeLessThan(40);
    }
  });

  it('stay readable in pins at the very corners of a page', async () => {
    for (const [pageIndex, page] of knownPages('rotated-cropped.pdf').entries()) {
      const [x0, y0, x1, y1] = page.cropBox;
      const corners: PdfPoint[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const colors = ['yellow', 'green', 'blue', 'pink'] as const;
      const marks = corners.map(([x, y], index) => noteAt(`note-${index}`, x, y, { pageIndex, color: colors[index] }));
      const exported = await exportAnnotatedPdf(fixture('rotated-cropped.pdf'), marks);
      const rendered = (await readWithPdfium(exported, SCALE))[pageIndex] as RenderedPage;
      for (const [index, corner] of corners.entries()) {
        const pin = boundsOfColor(rendered, rgb(MARK_COLORS[colors[index] as AnnotationColor].fill));
        const diameter = 2 * (NOTE_RADIUS - NOTE_OUTLINE_WIDTH / 2) * SCALE;
        expect(Math.abs(pin.right - pin.left - diameter)).toBeLessThanOrEqual(TOLERANCE);
        expect(Math.abs(pin.bottom - pin.top - diameter)).toBeLessThanOrEqual(TOLERANCE);
        // Only as far from the corner as it takes to show all of the pin.
        const { x, y } = pixelAt(page, rendered, corner);
        const reach = (NOTE_RADIUS + NOTE_OUTLINE_WIDTH / 2) * SCALE;
        expect(Math.abs(Math.abs((pin.left + pin.right) / 2 - x) - reach)).toBeLessThanOrEqual(TOLERANCE);
        expect(Math.abs(Math.abs((pin.top + pin.bottom) / 2 - y) - reach)).toBeLessThanOrEqual(TOLERANCE);
      }
    }
  });

  it('stay on the page when a mark touches its top left corner', async () => {
    for (const [pageIndex, page] of knownPages('rotated-cropped.pdf').entries()) {
      const [x0, y0, x1, y1] = page.cropBox;
      const turned = page.rotate % 180 !== 0;
      const mark = makeMark({
        id: 'a',
        kind: 'area',
        color: 'green',
        pageIndex,
        // Exactly the visible page, listed from the corner the reader sees first.
        geometry: {
          quad: ({
            0: [x0, y1, x1, y1, x1, y0, x0, y0],
            90: [x0, y0, x0, y1, x1, y1, x1, y0],
            180: [x1, y0, x0, y0, x0, y1, x1, y1],
            270: [x1, y1, x1, y0, x0, y0, x0, y1],
          }[page.rotate] ?? []) as unknown as Quad,
        },
      });
      const rendered = (await readWithPdfium(await exportAnnotatedPdf(fixture('rotated-cropped.pdf'), [mark]), SCALE))[
        pageIndex
      ] as RenderedPage;
      expect(rendered.width).toBeCloseTo((turned ? y1 - y0 : x1 - x0) * SCALE, 0);
      const tag = boundsOfColor(rendered, rgb(MARK_COLORS.green.fill));
      expect(tag).toMatchObject({ left: 0, top: 0 });
      expect(Math.abs(tag.right - TAG_HEIGHT * SCALE)).toBeLessThanOrEqual(TOLERANCE);
      expect(Math.abs(tag.bottom - TAG_HEIGHT * SCALE)).toBeLessThanOrEqual(TOLERANCE);
    }
  });
});

describe('pages with unusual structure', () => {
  async function pageWithContent(...streams: string[]): Promise<Uint8Array> {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const page = pdf.addPage([300, 200]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.node.setFontDictionary(PDFName.of('F1'), font.ref);
    page.node.set(
      PDFName.Contents,
      pdf.context.obj(streams.map((content) => pdf.context.register(pdf.context.flateStream(content)))),
    );
    return pdf.save();
  }

  const mark = noteAt('a', 150, 100, { color: 'pink' });

  it.each([
    ['never restores a changed coordinate system', ['q 3 0 0 3 40 40 cm', 'q 0.5 0 0 0.5 0 0 cm BT /F1 9 Tf (left open) Tj ET']],
    ['restores more often than it saves', ['Q Q 3 0 0 3 40 40 cm BT /F1 9 Tf (surplus) Tj ET']],
    ['changes the coordinate system outside any save', ['0.2 0 0 0.2 0 0 cm BT /F1 40 Tf 10 10 Td (bare) Tj ET']],
  ])('puts marks in the right place when the content %s', async (_, streams) => {
    const original = await pageWithContent(...streams);
    const [before] = await readWithPdfium(original, SCALE);
    const [after] = await readWithPdfium(await exportAnnotatedPdf(original, [mark]), SCALE);
    const bounds = boundsOfColor(after as RenderedPage, rgb(MARK_COLORS.pink.fill));
    expect(Math.abs((bounds.left + bounds.right) / 2 - 150 * SCALE)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs((bounds.top + bounds.bottom) / 2 - 100 * SCALE)).toBeLessThanOrEqual(TOLERANCE);
    expect(after?.text).toBe(before?.text);
    expect(before?.text).not.toBe('');
  });

  it('adds marks to an empty page', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 200]).setRotation(degrees(-90));
    const [page] = await readWithPdfium(await exportAnnotatedPdf(await pdf.save(), [mark]), SCALE);
    expect(boundsOfColor(page as RenderedPage, rgb(MARK_COLORS.pink.fill)).count).toBeGreaterThan(100);
  });

  it('tells apart pages for which the file repeats one page object', async () => {
    const pdf = await PDFDocument.create();
    const { ref } = pdf.addPage([300, 200]);
    pdf.addPage([300, 200]);
    pdf.catalog.Pages().Kids().push(ref);
    pdf.catalog.Pages().set(PDFName.of('Count'), pdf.context.obj(3));
    const marks = [mark, noteAt('b', 50, 50, { color: 'blue', pageIndex: 2 })];
    const pages = await readWithPdfium(await exportAnnotatedPdf(await pdf.save(), marks), SCALE);
    const shows = (color: AnnotationColor) => pages.map((page) => boundsOfColor(page, rgb(MARK_COLORS[color].fill)).count > 0);
    expect(shows('pink')).toEqual([true, false, false]);
    expect(shows('blue')).toEqual([false, false, true]);
  });

  it('leaves resources that pages share or inherit as they were for the other pages', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const shared = pdf.context.obj({ Font: { F1: font.ref }, XObject: {} });
    pdf.catalog.Pages().set(PDFName.Resources, pdf.context.register(shared));
    for (const text of ['first', 'second']) {
      const page = pdf.addPage([300, 200]);
      page.node.delete(PDFName.Resources);
      page.node.set(PDFName.Contents, pdf.context.register(pdf.context.stream(`BT /F1 20 Tf 40 150 Td (${text}) Tj ET`)));
    }
    const exported = await exportAnnotatedPdf(await pdf.save(), [mark]);
    expect((await readWithPdfium(exported)).map(({ text }) => text)).toEqual(['first', 'second']);

    const [marked, untouched] = (await PDFDocument.load(exported)).getPages();
    const xObjects = (page: typeof marked) =>
      page?.node.Resources()?.lookup(PDFName.XObject, PDFDict).keys().map(String) ?? [];
    expect(xObjects(marked)).toEqual([expect.stringMatching(/^\/ReviewMarks/)]);
    expect(xObjects(untouched)).toEqual([]);
    expect(untouched?.node.has(PDFName.Resources)).toBe(false);
    expect(untouched?.node.Contents()).not.toBeInstanceOf(PDFArray);
  });
});

describe('pages whose content is damaged or never finished', () => {
  const note = { id: 'note', x: 300, y: 100 };

  /** Counts the pixels that differ between two renderings, apart from those of the note. */
  function differencesBesideNote(before: RenderedPage, after: RenderedPage): number {
    const reach = (NOTE_RADIUS + NOTE_OUTLINE_WIDTH) * SCALE;
    let differences = 0;
    for (let y = 0; y < before.height; y++) {
      for (let x = 0; x < before.width; x++) {
        // Measured from the center of the pixel.
        if (Math.hypot(x + 0.5 - note.x * SCALE, y + 0.5 - (before.height - note.y * SCALE)) <= reach) continue;
        if (before.pixel(x, y).join() !== after.pixel(x, y).join()) differences++;
      }
    }
    return differences;
  }

  it.each([
    ['restores a state it never saved', 0],
    ['never ends a hidden layer', 1],
    ['is cut off in its compressed data', 2],
    ['stops in the middle of a string', 3],
    ['stops in the middle of an image', 4],
  ])('shows the marks in place and leaves the page as it was when the content %s', async (_, pageIndex) => {
    const original = fixture('unfinished-content.pdf');
    const page = knownPages('unfinished-content.pdf')[pageIndex] as KnownPage;
    const lines = page.items.map((item) => boxAlong(item, 0, -2, item.width, item.size));
    const noteMark = noteAt(note.id, note.x, note.y, { color: 'pink', pageIndex });
    const highlight = makeMark({ id: 'lines', kind: 'highlight', geometry: { quads: lines }, pageIndex });
    const [before, withNote, withBoth] = (await Promise.all(
      [original, await exportAnnotatedPdf(original, [noteMark]), await exportAnnotatedPdf(original, [noteMark, highlight])].map(
        async (file) => (await readWithPdfium(file, SCALE))[pageIndex],
      ),
    )) as [RenderedPage, RenderedPage, RenderedPage];

    expect(before.text).toContain(`Third line of page ${pageIndex + 1}`);
    expect(withNote.text).toBe(before.text);
    expect(differencesBesideNote(before, withNote)).toBe(0);

    const expected = lines.map((line) => expectedBounds(page, withBoth, line)) as [Edges, Edges, Edges];
    expectEdges(boundsOfColor(withBoth, tintOnWhite('yellow')), {
      left: expected[0].left,
      top: expected[0].top,
      right: Math.max(...expected.map(({ right }) => right)),
      bottom: expected[2].bottom,
    });
    const pin = boundsOfColor(withBoth, rgb(MARK_COLORS.pink.fill));
    expect(Math.abs((pin.left + pin.right) / 2 - note.x * SCALE)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs((pin.top + pin.bottom) / 2 - (withBoth.height - note.y * SCALE))).toBeLessThanOrEqual(TOLERANCE);
  });

  it('shows the marks wherever the content is cut off', async () => {
    // Contains every kind of token. Each page ends one byte later than the one before.
    const content = [
      'q 0.5 0 0 0.5 9 9 cm % (comment',
      '/Span << /ActualText (a (b)) /N [1 <41>] >> BDC BT /F1 40 Tf 1 0 0 1 9 -9 Tm [(cut) -2] TJ ET EMC',
      'q 9 0 0 9 60 60 cm BI /W 1 /H 1 /IM true ID \u0080 EI Q 5 5 90 90 re W n',
    ].join('\n');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let length = 0; length <= content.length; length++) {
      const { node } = pdf.addPage([100, 60]);
      node.setFontDictionary(PDFName.of('F1'), font.ref);
      node.set(PDFName.Contents, pdf.context.register(pdf.context.stream(content.slice(0, length))));
    }
    const marks = Array.from({ length: content.length + 1 }, (_, pageIndex) => noteAt(`${pageIndex}`, 80, 20, { color: 'pink', pageIndex }));
    const exported = await exportAnnotatedPdf(await pdf.save(), marks);

    const pins = (await readWithPdfium(exported, 1)).map((page) => boundsOfColor(page, rgb(MARK_COLORS.pink.fill)));
    const isInPlace = ({ left, top, right, bottom }: Edges) =>
      Math.abs((left + right) / 2 - 80) <= TOLERANCE && Math.abs((top + bottom) / 2 - 40) <= TOLERANCE;
    expect(pins.flatMap((pin, length) => (isInPlace(pin) ? [] : [content.slice(0, length)]))).toEqual([]);

    // PDF.js gives up at places that PDFium forgives, and draws nothing that comes after them.
    const viewer = await openPdf(exported);
    const missing: string[] = [];
    for (let length = 0; length <= content.length; length++) {
      const { fnArray } = await (await viewer.getPage(length)).getOperatorList();
      if (!fnArray.includes(OPS.paintFormXObjectBegin)) missing.push(content.slice(0, length));
    }
    await viewer.destroy();
    expect(missing).toEqual([]);
  });

  it('does not touch content that other pages share', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const content = pdf.context.register(pdf.context.stream('0.5 0 0 0.5 20 20 cm Q BT /F1 40 Tf 40 150 Td (shared) Tj ET'));
    for (let count = 0; count < 2; count++) {
      const { node } = pdf.addPage([400, 300]);
      node.setFontDictionary(PDFName.of('F1'), font.ref);
      node.set(PDFName.Contents, content);
    }
    const original = await pdf.save();
    const exported = await exportAnnotatedPdf(original, [noteAt(note.id, note.x, note.y)]);
    const [before, after] = await Promise.all([readWithPdfium(original, SCALE), readWithPdfium(exported, SCALE)]);
    for (const pageIndex of [0, 1]) {
      expect(after[pageIndex]?.text).toBe('shared');
      expect(differencesBesideNote(before[pageIndex] as RenderedPage, after[pageIndex] as RenderedPage)).toBe(0);
    }
    expect((await PDFDocument.load(exported)).getPage(1).node.get(PDFName.Contents)).toEqual(content);
  });

  it('leaves out references to content that the file lacks, because of which some readers show nothing', async () => {
    const pdf = await PDFDocument.create();
    const { node } = pdf.addPage([300, 200]);
    const content = pdf.context.register(pdf.context.stream('0 g 20 20 50 50 re f'));
    node.set(PDFName.Contents, pdf.context.obj([PDFRef.of(998), content, PDFRef.of(999)]));
    const exported = await PDFDocument.load(await exportAnnotatedPdf(await pdf.save(), [noteAt('a', 150, 100)]));
    const streams = exported.getPage(0).node.lookup(PDFName.Contents, PDFArray).asArray();
    expect(streams).toHaveLength(3);
    expect(streams[1]).toEqual(content);
    for (const stream of streams) expect(exported.context.lookup(stream)).toBeDefined();
  });
});

describe('look of marks', () => {
  const marks: ExportMark[] = [
    makeMark({ id: 'a', kind: 'highlight', geometry: { quads: [[60, 730, 200, 730, 200, 705, 60, 705]] } }),
  ];

  it('multiplies a highlight with the page so that text under it stays dark', async () => {
    const [before] = await readWithPdfium(fixture('text-mixed-sizes.pdf'), SCALE);
    const [after] = await readWithPdfium(await exportAnnotatedPdf(fixture('text-mixed-sizes.pdf'), marks), SCALE);
    let darkest = 255;
    for (let y = 125; y < 170; y++) {
      for (let x = 120; x < 400; x++) {
        const original = before?.pixel(x, y) ?? [];
        const marked = after?.pixel(x, y) ?? [];
        // Multiplying can only darken; a normal blend would lighten the dark letters.
        marked.forEach((value, channel) => expect(value).toBeLessThanOrEqual((original[channel] ?? 0) + 1));
        darkest = Math.min(darkest, Math.max(...marked));
      }
    }
    expect(darkest).toBeLessThan(50);
  });

  it('uses outline colors that stand out from white paper', () => {
    const luminance = (hex: string) => {
      const [red, green, blue] = rgb(hex).map((value) => {
        const share = value / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    for (const { edge } of Object.values(MARK_COLORS)) expect(1.05 / (luminance(edge) + 0.05)).toBeGreaterThan(3);
  });
});
