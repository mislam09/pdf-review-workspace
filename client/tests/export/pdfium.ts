/**
 * Reads PDFs with PDFium, the engine inside Chrome. It shares no code with PDF.js or pdf-lib,
 * so agreement with it shows that an exported file is right and not merely self-consistent.
 */
import { PDFiumLibrary } from '@hyzyla/pdfium';

export interface RenderedPage {
  readonly text: string;
  /** Displayed size in points, after the page's rotation. */
  readonly size: readonly [width: number, height: number];
  readonly width: number;
  readonly height: number;
  /** Red, green, blue at a pixel. */
  pixel(x: number, y: number): readonly [number, number, number];
}

export async function readWithPdfium(bytes: Uint8Array, scale = 2): Promise<RenderedPage[]> {
  const library = await PDFiumLibrary.init();
  const document = await library.loadDocument(bytes.slice());
  const pages: RenderedPage[] = [];
  for (const page of document.pages()) {
    const { data, width, height, originalWidth, originalHeight } = await page.render({ scale, render: 'bitmap' });
    // The bitmap lives in PDFium's memory, which is released below.
    const pixels = data.slice();
    pages.push({
      text: page.getText(),
      size: [originalWidth, originalHeight],
      width,
      height,
      pixel: (x, y) => {
        const offset = (y * width + x) * 4;
        return [pixels[offset] ?? -1, pixels[offset + 1] ?? -1, pixels[offset + 2] ?? -1];
      },
    });
  }
  document.destroy();
  library.destroy();
  return pages;
}

/** Bounding box, in pixels, of everything that has (nearly) the given colour. */
export function boundsOfColor(
  page: RenderedPage,
  [red, green, blue]: readonly [number, number, number],
  tolerance = 4,
): { left: number; top: number; right: number; bottom: number; count: number } {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity, count: 0 };
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < page.width; x++) {
      const [r, g, b] = page.pixel(x, y);
      if (Math.max(Math.abs(r - red), Math.abs(g - green), Math.abs(b - blue)) > tolerance) continue;
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x + 1);
      bounds.bottom = Math.max(bounds.bottom, y + 1);
      bounds.count++;
    }
  }
  return bounds;
}
