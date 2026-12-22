import {
  PDFArray,
  PDFDict,
  PDFHeader,
  PDFName,
  PDFNumber,
  PDFPageLeaf,
  PDFPageTree,
  PDFRawStream,
  PDFStream,
  beginMarkedContent,
  decodePDFRawStream,
  drawObject,
  endMarkedContent,
  popGraphicsState,
  pushGraphicsState,
  type PDFContext,
  type PDFDocument,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import { normalizeRotation, visiblePageBox, type PageBox } from '../pdf/geometry';
import { AREA_FILL_OPACITY, HIGHLIGHT_OPACITY } from '../pdf/markLayout';
import { findStateImbalance, type StateImbalance } from './graphicsState';
import { GRAPHICS_STATES, drawMarks, type NumberedMark } from './markAppearance';
import { compareMarks, numberMarks } from './numbering';
import { openForExport } from './original';
import type { ExportMark } from './types';

/** Page size PDF readers fall back to when a page does not declare a usable one. */
const LETTER: PageBox = [0, 0, 612, 792];

function readBox(page: PDFPage, name: 'MediaBox' | 'CropBox'): PageBox | null {
  const { node } = page;
  const array = node.context.lookup(node.getInheritableAttribute(PDFName.of(name)));
  if (!(array instanceof PDFArray) || array.size() !== 4) return null;
  const values = array.asArray().map((item) => node.context.lookup(item));
  if (!values.every((value) => value instanceof PDFNumber)) return null;
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = values.map((value) => value.asNumber());
  const box: PageBox = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  return box[2] > box[0] && box[3] > box[1] ? box : null;
}

function readRotation(page: PDFPage): number {
  const value = page.node.context.lookup(page.node.getInheritableAttribute(PDFName.of('Rotate')));
  return value instanceof PDFNumber ? normalizeRotation(value.asNumber()) : 0;
}

function readContents(page: PDFPage): PDFObject[] {
  const entry = page.node.get(PDFName.of('Contents'));
  const contents = page.node.context.lookup(entry);
  if (contents instanceof PDFArray) return contents.asArray();
  return entry && contents instanceof PDFStream ? [entry] : [];
}

/** Joins the page's content streams as a reader would, with white space in between. */
function decodeContents(context: PDFContext, contents: readonly PDFObject[]): Uint8Array {
  const parts = contents
    .map((item) => context.lookup(item))
    .filter((stream) => stream instanceof PDFRawStream)
    .map((stream) => decodePDFRawStream(stream).decode());
  const joined = new Uint8Array(parts.reduce((size, part) => size + part.length + 1, 0)).fill(0x20);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length + 1;
  }
  return joined;
}

function measureImbalance(context: PDFContext, contents: readonly PDFObject[]): StateImbalance {
  try {
    return findStateImbalance(decodeContents(context, contents));
  } catch (error) {
    // Damaged content that readers skip over cannot be measured. Assuming it is balanced
    // is right for nearly all files, and refusing the export would help nobody.
    console.warn('Page content could not be decoded; assuming balanced graphics state', error);
    return { missingSaves: 0, missingRestores: 0 };
  }
}

/** Copies a dictionary so that additions stay on this page even if other pages share it. */
function copyOf(context: PDFContext, source: PDFObject | undefined): PDFDict {
  const dict = context.lookup(source);
  return dict instanceof PDFDict ? dict.clone() : PDFDict.withContext(context);
}

function addMarksToPage(pdf: PDFDocument, page: PDFPage, marks: readonly NumberedMark[]): void {
  const { context } = pdf;
  const { node } = page;
  const box = visiblePageBox(readBox(page, 'MediaBox') ?? LETTER, readBox(page, 'CropBox'));

  // A form object brings its own resources, so the page's need only one new entry.
  const appearance = context.register(
    context.formXObject(drawMarks(marks, { rotation: readRotation(page), box }), {
      BBox: context.obj([...box]),
      Resources: {
        ExtGState: {
          [GRAPHICS_STATES.highlight]: { Type: 'ExtGState', BM: 'Multiply', ca: HIGHLIGHT_OPACITY },
          [GRAPHICS_STATES.areaFill]: { Type: 'ExtGState', BM: 'Multiply', ca: AREA_FILL_OPACITY },
          [GRAPHICS_STATES.solid]: { Type: 'ExtGState', BM: 'Normal', ca: 1, CA: 1 },
        },
      },
    }),
  );

  const resources = copyOf(context, node.getInheritableAttribute(PDFName.Resources));
  const xObjects = copyOf(context, resources.get(PDFName.XObject));
  const name = xObjects.uniqueKey('ReviewMarks');
  xObjects.set(name, appearance);
  resources.set(PDFName.XObject, xObjects);
  node.set(PDFName.Resources, resources);

  const contents = readContents(page);
  const { missingSaves, missingRestores } = measureImbalance(context, contents);
  const before = context.contentStream(Array.from({ length: missingSaves + 1 }, pushGraphicsState));
  const after = context.contentStream([
    ...Array.from({ length: missingRestores + 1 }, popGraphicsState),
    // An artifact is skipped by screen readers, which find the comments in the report instead.
    beginMarkedContent('Artifact'),
    drawObject(name),
    endMarkedContent(),
  ]);
  node.set(PDFName.Contents, context.obj([context.register(before), ...contents, context.register(after)]));
}

/**
 * Gives every page an object of its own. Some files list one page object several times, and
 * marks added to it would then appear on each of those pages.
 */
function separateRepeatedPages(pdf: PDFDocument): void {
  const seen = new Set<PDFPageLeaf>();
  const visit = (tree: PDFPageTree) => {
    const kids = tree.Kids();
    for (let index = 0; index < kids.size(); index++) {
      const node = kids.lookup(index);
      if (node instanceof PDFPageTree) visit(node);
      else if (node instanceof PDFPageLeaf && seen.has(node)) kids.set(index, pdf.context.register(node.clone()));
      else if (node instanceof PDFPageLeaf) seen.add(node);
    }
  };
  visit(pdf.catalog.Pages());
}

/** Blend modes and object streams, both used here, need at least these PDF versions. */
function raiseVersion(pdf: PDFDocument): void {
  const version = /%PDF-(\d+\.\d+)/.exec(pdf.context.header.toString())?.[1];
  if (Number(version) < 1.7) pdf.context.header = PDFHeader.forVersion(1, 7);
}

/**
 * Returns a copy of the original with the marks drawn into its pages. The copy keeps the
 * original's pages and text; the marks become part of the page and are not editable. The
 * same input always gives the same bytes.
 */
export async function exportAnnotatedPdf(
  originalBytes: Uint8Array,
  marks: readonly ExportMark[],
): Promise<Uint8Array> {
  const pdf = await openForExport(originalBytes);
  separateRepeatedPages(pdf);
  const pages = pdf.getPages();
  const numbers = numberMarks(marks);

  const byPage = new Map<number, NumberedMark[]>();
  for (const mark of [...marks].sort(compareMarks)) {
    if (!pages[mark.pageIndex]) {
      throw new RangeError(`A mark is on page ${mark.pageIndex + 1}, but the document has ${pages.length} pages.`);
    }
    const onPage = byPage.get(mark.pageIndex) ?? [];
    onPage.push({ mark, number: numbers.get(mark.id) as number });
    byPage.set(mark.pageIndex, onPage);
  }
  for (const [pageIndex, onPage] of byPage) addMarksToPage(pdf, pages[pageIndex] as PDFPage, onPage);

  raiseVersion(pdf);
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}
