import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFContext, type PDFObject } from 'pdf-lib';
import { openForExport } from './original';

const SIGNATURES_EXIST = 1;

/** Looks for a signed signature field, following field groups but not reference loops. */
function hasSignedField(context: PDFContext, fields: PDFObject | undefined, seen: Set<PDFDict>): boolean {
  const list = context.lookup(fields);
  if (!(list instanceof PDFArray)) return false;
  return list.asArray().some((entry) => {
    const field = context.lookup(entry);
    if (!(field instanceof PDFDict) || seen.has(field)) return false;
    seen.add(field);
    const isSignature = field.lookup(PDFName.of('FT')) === PDFName.of('Sig');
    if (isSignature && field.lookup(PDFName.of('V')) instanceof PDFDict) return true;
    return hasSignedField(context, field.get(PDFName.of('Kids')), seen);
  });
}

/**
 * Whether the file says that it is signed: through the form's signature flag, a signature
 * field with a value, or document permissions granted by a signature. The signature itself is
 * not checked. This decides whether to warn that it will not cover the exported copy.
 */
export async function declaresSignature(bytes: Uint8Array): Promise<boolean> {
  const { catalog, context } = await openForExport(bytes);
  const permissions = catalog.lookup(PDFName.of('Perms'));
  if (permissions instanceof PDFDict && permissions.keys().length > 0) return true;
  const form = catalog.lookup(PDFName.of('AcroForm'));
  if (!(form instanceof PDFDict)) return false;
  const flags = form.lookup(PDFName.of('SigFlags'));
  if (flags instanceof PDFNumber && (flags.asNumber() & SIGNATURES_EXIST) !== 0) return true;
  return hasSignedField(context, form.get(PDFName.of('Fields')), new Set());
}
