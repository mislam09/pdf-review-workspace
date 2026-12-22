import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { repositoryRoot } from './environment';

export const fixturePath = (name: string): string => join(repositoryRoot, 'tests/fixtures/pdf', name);

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface RenderedPage {
  width: number;
  height: number;
  text: string;
  /** Color at a device pixel of the page as a reader sees it. */
  pixel(x: number, y: number): [red: number, green: number, blue: number];
}

/** Reads a PDF with PDFium, which shares no code with the PDF.js viewer or the pdf-lib exporter. */
export async function readWithPdfium(bytes: Uint8Array, scale = 2): Promise<RenderedPage[]> {
  const library = await PDFiumLibrary.init();
  try {
    const document = await library.loadDocument(bytes);
    try {
      const pages: RenderedPage[] = [];
      for (const page of document.pages()) {
        const { data, width, height } = await page.render({ scale, render: async (bitmap) => bitmap.data });
        const pixels = Uint8Array.from(data);
        pages.push({
          width,
          height,
          text: page.getText(),
          pixel(x, y) {
            const offset = (Math.round(y) * width + Math.round(x)) * 4;
            return [pixels[offset] ?? 0, pixels[offset + 1] ?? 0, pixels[offset + 2] ?? 0];
          },
        });
      }
      return pages;
    } finally {
      document.destroy();
    }
  } finally {
    library.destroy();
  }
}

export interface FixturePage {
  rotate: 0 | 90 | 180 | 270;
  mediaBox: [number, number, number, number];
  cropBox: [number, number, number, number];
  items: { text: string; x: number; y: number; size: number; rotate: number; width: number }[];
}

export interface Fixture {
  sizeBytes: number;
  sha256: string;
  pageCount?: number;
  pages?: FixturePage[];
}

export const fixtures = JSON.parse(
  readFileSync(join(repositoryRoot, 'tests/fixtures/manifest.json'), 'utf8'),
) as Record<string, Fixture>;
