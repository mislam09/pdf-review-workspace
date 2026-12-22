import { safeFileName } from '../export/fileNames';
import { saveFile } from '../export/saveFile';
import type { ProfileStore, ReviewState } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';

export type ExportFormat = 'pdf' | 'bundle';

/** Saves the file exactly as it was imported. */
export async function downloadOriginal(
  store: ProfileStore,
  document: Pick<DocumentRecord, 'id' | 'originalName'>,
): Promise<void> {
  saveFile(await store.readFile(document.id), safeFileName(document.originalName, '.pdf'), 'application/pdf');
}

/** Tells whether the original declares a digital signature, which an edited copy cannot keep. */
export async function declaresSignature(store: ProfileStore, documentId: string): Promise<boolean> {
  const signature = await import('../export/signature');
  return signature.declaresSignature(await store.readFileBytes(documentId));
}

/** Creates the export from the marks as they are shown now and saves it. Returns the file name. */
export async function exportReview(store: ProfileStore, review: ReviewState, format: ExportFormat): Promise<string> {
  // PDF writing code is large and rarely needed, so it is loaded on first use. The service
  // worker keeps it available offline.
  const [bundle, { exportAnnotatedPdf }, signature] = await Promise.all([
    import('../export/reviewBundle'),
    import('../export/annotatedPdf'),
    import('../export/signature'),
  ]);
  const { document, marks, attention } = review;
  const originalBytes = await store.readFileBytes(document.id);
  if (format === 'pdf') {
    const name = bundle.reviewedPdfName(document.title);
    saveFile(new Uint8Array(await exportAnnotatedPdf(originalBytes, marks)), name, 'application/pdf');
    return name;
  }
  const name = bundle.reviewBundleName(document.title);
  const zip = await bundle.buildReviewBundle({
    originalBytes,
    document,
    marks,
    exportedAt: new Date(),
    notes: {
      excludedDrafts: attention.length,
      signatureDeclared: await signature.declaresSignature(originalBytes),
    },
  });
  saveFile(new Uint8Array(zip), name, 'application/zip');
  return name;
}
