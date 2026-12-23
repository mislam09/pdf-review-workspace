import {
  PDFDict,
  PDFHeader,
  PDFName,
  PDFPageLeaf,
  PDFPageTree,
  type PDFContext,
  type PDFDocument,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import { AREA_FILL_OPACITY, HIGHLIGHT_OPACITY } from '../pdf/markLayout';
import { GRAPHICS_STATES, drawMarks, type NumberedMark } from './markAppearance';
import { compareMarks, numberMarks } from './numbering';
import { openForExport } from './original';
import { settleContent } from './pageContent';
import { readContents, readRotation, readVisibleBox } from './pageStructure';
import type { ExportMark } from './types';

/** Copies a dictionary so that additions stay on this page even if other pages share it. */
function copyOf(context: PDFContext, source: PDFObject | undefined): PDFDict {
  const dict = context.lookup(source);
  return dict instanceof PDFDict ? dict.clone() : PDFDict.withContext(context);
}

function addMarksToPage(pdf: PDFDocument, page: PDFPage, marks: readonly NumberedMark[]): void {
  const { context } = pdf;
  const { node } = page;
  const box = readVisibleBox(page);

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

  const { streams, closing } = settleContent(context, readContents(page));
  const before = context.register(context.flateStream('q\n'));
  // An artifact is skipped by screen readers, which find the comments in the report instead.
  const after = context.register(context.flateStream(`${closing}Q\n/Artifact BMC\n${name.toString()} Do\nEMC\n`));
  node.set(PDFName.Contents, context.obj([before, ...streams, after]));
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
