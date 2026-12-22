import { zipSync } from 'fflate';
import { exportAnnotatedPdf } from './annotatedPdf';
import { buildCommentsReport, encodeReport } from './commentsReport';
import { safeFileName } from './fileNames';
import type { ExportDocument, ExportMark, ExportNotes } from './types';

export const reviewedPdfName = (title: string) => safeFileName(title, ' - reviewed.pdf');
export const reviewBundleName = (title: string) => safeFileName(title, ' - review.zip');

/**
 * Builds a ZIP file with the reviewed copy of the PDF and the comments report. Both come
 * from the same marks, so the numbers in one always refer to the other.
 */
export async function buildReviewBundle({
  originalBytes,
  document,
  marks,
  exportedAt,
  notes,
}: {
  readonly originalBytes: Uint8Array;
  readonly document: ExportDocument;
  readonly marks: readonly ExportMark[];
  readonly exportedAt: Date;
  readonly notes?: ExportNotes;
}): Promise<Uint8Array> {
  const reviewedPdf = await exportAnnotatedPdf(originalBytes, marks);
  const report = encodeReport(buildCommentsReport({ document, marks, exportedAt, notes }));
  return zipSync(
    {
      // PDF streams are compressed already; a second pass costs time and saves next to nothing.
      [reviewedPdfName(document.title)]: [reviewedPdf, { level: 0 }],
      'comments.txt': [report, { level: 6 }],
    },
    { mtime: exportedAt },
  );
}
