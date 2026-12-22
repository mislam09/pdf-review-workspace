import { ParseSpeeds, PDFDocument } from 'pdf-lib';

export class EncryptedOriginalError extends Error {
  override readonly name = 'EncryptedOriginalError';

  constructor() {
    super('An encrypted PDF cannot be exported.');
  }
}

/**
 * Parses a private copy of the original for export. Import validation uses the same
 * function, so a file that cannot be exported later is refused before it is added.
 */
export async function openForExport(originalBytes: Uint8Array): Promise<PDFDocument> {
  const pdf = await PDFDocument.load(originalBytes.slice(), {
    // Dates and producer stay those of the source; this also keeps the output reproducible.
    updateMetadata: false,
    parseSpeed: ParseSpeeds.Medium,
    // pdf-lib's own error for this case is compiled in a way that defeats `instanceof`.
    ignoreEncryption: true,
  });
  if (pdf.isEncrypted) throw new EncryptedOriginalError();
  return pdf;
}
