/** Stands in for src/pdf/pdfjsAssets.ts under Node, where PDF.js reads its files from disk. */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

export const PDF_WORKER_URL = pathToFileURL(join(root, 'legacy/build/pdf.worker.mjs')).href;

export const PDF_ASSET_URLS = {
  cMapUrl: `${join(root, 'cmaps')}/`,
  standardFontDataUrl: `${join(root, 'standard_fonts')}/`,
  wasmUrl: `${join(root, 'wasm')}/`,
  iccUrl: `${join(root, 'iccs')}/`,
};
