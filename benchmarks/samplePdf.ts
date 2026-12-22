import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import type { Random } from './random';
import { sampleText } from './sampleText';

export interface SamplePdfOptions {
  readonly pageCount: number;
  readonly targetBytes: number;
  readonly random: Random;
}

const IMAGE_WIDTH = 1000;
const LINES_PER_PAGE = 26;
const FIXED_DATE = new Date('2026-01-01T00:00:00.000Z');

/**
 * Builds a report-like PDF: text on every page and one grayscale picture, whose size makes up the
 * difference to the wanted file size. The picture is noise, which like a photograph hardly compresses.
 */
export async function createSamplePdf({ pageCount, targetBytes, random }: SamplePdfOptions): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Synthetic benchmark document');
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const imageRows = Math.max(1, Math.round(targetBytes / pageCount / IMAGE_WIDTH));
  for (let number = 1; number <= pageCount; number += 1) {
    const page = pdf.addPage([612, 792]);
    drawText(page, font, number, random);
    drawNoise(page, imageRows, random);
  }
  return new Uint8Array(await pdf.save());
}

function drawText(page: PDFPage, font: PDFFont, number: number, random: Random): void {
  page.drawText(`Section ${number}`, { x: 72, y: 720, size: 15, font });
  for (let line = 0; line < LINES_PER_PAGE; line += 1) {
    page.drawText(sampleText(random, 80), { x: 72, y: 694 - line * 14, size: 10, font });
  }
}

function drawNoise(page: PDFPage, rows: number, random: Random): void {
  const pixels = Uint8Array.from({ length: IMAGE_WIDTH * rows }, () => Math.floor(random() * 256));
  const image = page.doc.context.stream(pixels, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: IMAGE_WIDTH,
    Height: rows,
    ColorSpace: 'DeviceGray',
    BitsPerComponent: 8,
  });
  const name = page.node.newXObject('Picture', page.doc.context.register(image));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(468, 0, 0, 240, 72, 60), drawObject(name), popGraphicsState());
}
