import { PDFArray, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFPage } from 'pdf-lib';
import { normalizeRotation, visiblePageBox, type PageBox } from '../pdf/geometry';
import { isReadable } from './pageContent';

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

export const readVisibleBox = (page: PDFPage): PageBox =>
  visiblePageBox(readBox(page, 'MediaBox') ?? LETTER, readBox(page, 'CropBox'));

export function readRotation(page: PDFPage): number {
  const value = page.node.context.lookup(page.node.getInheritableAttribute(PDFName.of('Rotate')));
  return value instanceof PDFNumber ? normalizeRotation(value.asNumber()) : 0;
}

/** The page's content streams. References to streams that the file lacks are left out. */
export function readContents(page: PDFPage): PDFRef[] {
  const { context } = page.node;
  const entry = page.node.get(PDFName.of('Contents'));
  const contents = context.lookup(entry);
  const items = contents instanceof PDFArray ? contents.asArray() : [entry];
  return items.filter((item) => item instanceof PDFRef && context.lookup(item) instanceof PDFRawStream) as PDFRef[];
}

/** Distance in user space that two readings of the same number may differ by. */
const ROUNDING = 0.01;

/**
 * Whether the export reads a page as the viewer does. The two use different parsers, and in a
 * file with several versions of an object they may pick different ones. Marks would then be
 * exported onto another page than the one that was reviewed.
 */
export function matchesViewer(
  page: PDFPage,
  viewer: { readonly view: readonly number[]; readonly rotate: number },
): boolean {
  return (
    readRotation(page) === viewer.rotate &&
    readVisibleBox(page).every((value, index) => Math.abs(value - (viewer.view[index] ?? NaN)) < ROUNDING)
  );
}

export const hasReadableContents = (page: PDFPage): boolean =>
  readContents(page).every((ref) => isReadable(page.node.context.lookup(ref) as PDFRawStream));
