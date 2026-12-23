/** Stands in for src/pdf/engine.ts with a small document whose text the test chooses. */
import type { PdfHandle } from '../../../src/pdf/engine';

/** One string per page. */
export const documentText = { pages: ['First page', 'Second page', 'Third page'] };

/** Set to make the document fail to open, or to make it wait. */
export const opening: { error: Error | null; gate: Promise<void> | null } = { error: null, gate: null };

export async function openPdf(): Promise<Partial<PdfHandle>> {
  if (opening.error) throw opening.error;
  await opening.gate;
  return {
    pageCount: documentText.pages.length,
    title: null,
    getPageSize: () => Promise.resolve({ width: 612, height: 792 }),
    getTextContent: (pageIndex) =>
      Promise.resolve({
        items: [{ str: documentText.pages[pageIndex] ?? '', hasEOL: true }],
      } as unknown as Awaited<ReturnType<PdfHandle['getTextContent']>>),
    destroy: () => Promise.resolve(),
  };
}
