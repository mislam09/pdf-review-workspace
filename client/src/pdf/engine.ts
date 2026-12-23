import {
  AnnotationMode,
  GlobalWorkerOptions,
  PasswordException,
  VerbosityLevel,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import { LIMITS } from '../domain/model';
import { PDF_ASSET_URLS, PDF_WORKER_URL } from './pdfjsAssets';
import { inReadingOrder } from './textFlow';

GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;

export type PdfTextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

/** An open document. Close it with `destroy()`, which also ends its worker. */
export interface PdfHandle {
  readonly pageCount: number;
  /** Title from the file's own metadata, or null when it has none. */
  readonly title: string | null;
  getPage(pageIndex: number): Promise<PDFPageProxy>;
  /** Displayed size in points, with the page's own rotation applied. Pages can differ. */
  getPageSize(pageIndex: number): Promise<{ readonly width: number; readonly height: number }>;
  getTextContent(pageIndex: number): Promise<PdfTextContent>;
  destroy(): Promise<void>;
}

export type PdfProblemCode =
  | 'file_too_large'
  | 'pdf_invalid'
  | 'pdf_encrypted'
  | 'pdf_too_many_pages'
  | 'pdf_unsupported';

export type PdfInspection =
  | { readonly ok: true; readonly pageCount: number; readonly title: string | null }
  | { readonly ok: false; readonly code: PdfProblemCode; readonly message: string };

const MESSAGES: Record<PdfProblemCode, string> = {
  file_too_large: `This file is larger than ${LIMITS.maxFileBytes / 1024 / 1024} MB, which is the largest size this application can open.`,
  pdf_invalid: 'This file is not a readable PDF. It may be damaged or incomplete.',
  pdf_encrypted: 'This PDF is protected with a password or permission settings. Remove the protection and open it again.',
  pdf_too_many_pages: `This PDF has more than ${LIMITS.maxPages} pages, which is the most this application can open.`,
  pdf_unsupported: 'This PDF opens, but part of it cannot be displayed or exported reliably, so it was not added.',
};

const problem = (code: PdfProblemCode): PdfInspection => ({ ok: false, code, message: MESSAGES[code] });

function startLoading(bytes: Uint8Array) {
  return getDocument({
    ...PDF_ASSET_URLS,
    // PDF.js transfers the buffer to its worker, which would empty the caller's copy.
    data: bytes.slice(),
    enableXfa: false,
    disableWorkerRendering: true,
    verbosity: VerbosityLevel.ERRORS,
  });
}

/** The text of a page. The text layer and the search index both use this, so their item numbers agree. */
export async function readPageText(page: PDFPageProxy): Promise<PdfTextContent> {
  const content = await page.getTextContent();
  return { ...content, items: inReadingOrder(content.items.filter((item) => 'str' in item)) };
}

async function readInfo(pdf: PDFDocumentProxy): Promise<{ title: string | null; encrypted: boolean }> {
  const info = (await pdf.getMetadata()).info as { Title?: unknown; EncryptFilterName?: unknown };
  const title = typeof info.Title === 'string' ? info.Title.trim() : '';
  // A file with only an owner password opens without asking for one. The name of its
  // encryption handler is the one sign of it that survives parsing.
  return { title: title === '' ? null : title, encrypted: info.EncryptFilterName != null };
}

/** Opens a document that has already passed `inspectPdf`. The caller keeps its own bytes. */
export async function openPdf(bytes: Uint8Array): Promise<PdfHandle> {
  const task = startLoading(bytes);
  try {
    const pdf = await task.promise;
    const { title } = await readInfo(pdf);
    // Async, so that asking a closed document for a page rejects instead of throwing.
    const getPage = async (pageIndex: number) => pdf.getPage(pageIndex + 1);
    return {
      pageCount: pdf.numPages,
      title,
      getPage,
      getPageSize: async (pageIndex) => {
        const { width, height } = (await getPage(pageIndex)).getViewport({ scale: 1 });
        return { width, height };
      },
      getTextContent: async (pageIndex) => readPageText(await getPage(pageIndex)),
      destroy: () => task.destroy(),
    };
  } catch (error) {
    await task.destroy();
    throw error;
  }
}

/** Width in pixels of the trial rendering; enough to exercise fonts and images cheaply. */
const TRIAL_RENDER_WIDTH = 200;

async function renderTrial(pdf: PDFDocumentProxy, page: PDFPageProxy): Promise<void> {
  const viewport = page.getViewport({ scale: TRIAL_RENDER_WIDTH / page.getViewport({ scale: 1 }).width });
  const factory = pdf.canvasFactory as {
    create(width: number, height: number): { canvas: HTMLCanvasElement };
    destroy(target: { canvas: HTMLCanvasElement }): void;
  };
  const target = factory.create(Math.ceil(viewport.width), Math.max(1, Math.ceil(viewport.height)));
  try {
    // The print intent does not wait for animation frames, which stop in a background tab.
    await page.render({ canvas: target.canvas, viewport, intent: 'print', annotationMode: AnnotationMode.ENABLE })
      .promise;
  } finally {
    factory.destroy(target);
  }
}

/** Header positions beyond this are not accepted by common PDF readers. */
const HEADER_SEARCH_BYTES = 1024;

function hasPdfHeader(bytes: Uint8Array): boolean {
  return new TextDecoder('latin1').decode(bytes.subarray(0, HEADER_SEARCH_BYTES)).includes('%PDF-');
}

/**
 * Checks that a file can be opened, displayed and exported before it is added to the
 * library. Problems with the file are returned; only an abort is thrown.
 */
export async function inspectPdf(
  bytes: Uint8Array,
  { signal }: { signal?: AbortSignal } = {},
): Promise<PdfInspection> {
  signal?.throwIfAborted();
  if (bytes.byteLength > LIMITS.maxFileBytes) return problem('file_too_large');
  if (!hasPdfHeader(bytes)) return problem('pdf_invalid');

  // Loaded on demand: pdf-lib is large and nothing else at start-up needs it.
  const [{ openForExport, EncryptedOriginalError }, { hasReadableContents, matchesViewer }] = await Promise.all([
    import('../export/original'),
    import('../export/pageStructure'),
  ]);

  const task = startLoading(bytes);
  try {
    let pdf: PDFDocumentProxy;
    try {
      pdf = await task.promise;
    } catch (error) {
      if (error instanceof PasswordException) return problem('pdf_encrypted');
      // PDF.js reports an encryption method it does not know as a damaged file.
      const isEncrypted = await openForExport(bytes).then(
        () => false,
        (reason: unknown) => reason instanceof EncryptedOriginalError,
      );
      return problem(isEncrypted ? 'pdf_encrypted' : 'pdf_invalid');
    }
    signal?.throwIfAborted();

    const { title, encrypted } = await readInfo(pdf);
    if (encrypted) return problem('pdf_encrypted');
    if (pdf.numPages < 1) return problem('pdf_invalid');
    if (pdf.numPages > LIMITS.maxPages) return problem('pdf_too_many_pages');

    try {
      const exportPages = (await openForExport(bytes)).getPages();
      if (exportPages.length !== pdf.numPages) return problem('pdf_unsupported');
      for (const [pageIndex, exportPage] of exportPages.entries()) {
        signal?.throwIfAborted();
        const page = await pdf.getPage(pageIndex + 1);
        const { width, height } = page.getViewport({ scale: 1 });
        if (!(width > 0 && height > 0)) return problem('pdf_unsupported');
        if (!matchesViewer(exportPage, page) || !hasReadableContents(exportPage)) return problem('pdf_unsupported');
        if (pageIndex === 0) await renderTrial(pdf, page);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof EncryptedOriginalError) return problem('pdf_encrypted');
      console.warn('PDF inspection failed', error);
      return problem('pdf_unsupported');
    }
    signal?.throwIfAborted();
    return { ok: true, pageCount: pdf.numPages, title };
  } finally {
    await task.destroy();
  }
}

/** Lowercase hexadecimal SHA-256, the identity of a file's bytes across the app and server. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
