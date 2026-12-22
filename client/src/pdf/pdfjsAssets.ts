/**
 * Where the browser finds the parts of PDF.js that are loaded by URL. Kept apart from the
 * engine because these addresses only mean something inside a Vite build.
 *
 * The app uses PDF.js's "legacy" build. The default one calls JavaScript built-ins that only
 * the newest browsers have, and that the Node version running the tests lacks.
 */
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export const PDF_WORKER_URL: string = workerUrl;

/** Copied into the build by vite.config.ts, so that nothing is fetched from another site. */
const base = `${import.meta.env.BASE_URL}pdfjs/`;

export const PDF_ASSET_URLS = {
  cMapUrl: `${base}cmaps/`,
  standardFontDataUrl: `${base}standard_fonts/`,
  wasmUrl: `${base}wasm/`,
  iccUrl: `${base}iccs/`,
};
