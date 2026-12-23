import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../../src/domain/model';
import { inspectPdf, openPdf, sha256Hex } from '../../src/pdf/engine';
import { fixture, manifest } from './fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

/** Appends bytes after the end of the file, which readers ignore, to reach an exact size. */
function padTo(bytes: Uint8Array, size: number): Uint8Array {
  const padded = new Uint8Array(size).fill(0x20);
  padded.set(bytes);
  return padded;
}

describe('inspectPdf', () => {
  it.each([
    ['text-mixed-sizes.pdf', 5, 'Mixed page sizes'],
    ['rotated-cropped.pdf', 5, 'Rotated and cropped pages'],
    ['image-only.pdf', 1, 'Image-only page'],
    ['pages-250.pdf', 250, '250 pages'],
    ['active-content.pdf', 1, 'Active content'],
    ['signature-field.pdf', 1, 'Signature field'],
    ['unfinished-content.pdf', 5, 'Unfinished page content'],
    ['right-to-left.pdf', 1, 'Right-to-left text'],
    ['dense-lines.pdf', 1, 'Dense lines'],
  ])('accepts %s', async (name, pageCount, title) => {
    expect(await inspectPdf(fixture(name))).toEqual({ ok: true, pageCount, title });
  });

  it.each([
    ['pages-251.pdf', 'pdf_too_many_pages'],
    ['encrypted-user-password.pdf', 'pdf_encrypted'],
    ['encrypted-owner-only.pdf', 'pdf_encrypted'],
    ['corrupt.pdf', 'pdf_invalid'],
    ['not-a-pdf.pdf', 'pdf_invalid'],
    ['empty.pdf', 'pdf_invalid'],
    ['stale-revision.pdf', 'pdf_unsupported'],
  ])('refuses %s as %s', async (name, code) => {
    const result = await inspectPdf(fixture(name));
    expect(result).toMatchObject({ ok: false, code });
    expect(!result.ok && result.message).toMatch(/^This (PDF|file) .+\.$/);
  });

  it('covers every fixture', () => {
    expect(Object.keys(manifest)).toHaveLength(16);
  });

  it('accepts a file of exactly the size limit and refuses one byte more', async () => {
    const original = fixture('text-mixed-sizes.pdf');
    expect(await inspectPdf(padTo(original, LIMITS.maxFileBytes))).toMatchObject({ ok: true, pageCount: 5 });
    expect(await inspectPdf(padTo(original, LIMITS.maxFileBytes + 1))).toMatchObject({ code: 'file_too_large' });
  });

  it('refuses a document without pages', async () => {
    const pdf = await PDFDocument.create();
    expect(await inspectPdf(await pdf.save({ addDefaultPage: false }))).toMatchObject({ code: 'pdf_invalid' });
  });

  it('refuses a document PDF.js can repair but the exporter cannot read', async () => {
    const text = new TextDecoder('latin1').decode(fixture('active-content.pdf'));
    // Without /Type the page is still displayed, but pdf-lib does not recognize it as a page.
    const broken = text.replace(/\/Type \/Page$/m, '');
    expect(broken).not.toBe(text);
    const bytes = Uint8Array.from(broken, (character) => character.charCodeAt(0));
    expect(await inspectPdf(bytes)).toMatchObject({ code: 'pdf_unsupported' });
  });

  it.each([
    ['an unknown encoding', { Filter: 'Unknown' }],
    ['one encoding after another that is unknown', { Filter: ['ASCIIHexDecode', 'Unknown'] }],
    ['a predictor', { Filter: 'FlateDecode', DecodeParms: { Predictor: 12, Columns: 4 } }],
  ])('refuses page content with %s, which the exporter could not check', async (_, entries) => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const { node } = pdf.addPage();
    const content = PDFRawStream.of(pdf.context.obj({ ...entries, Length: 0 }), new Uint8Array());
    node.set(PDFName.Contents, pdf.context.register(content));
    expect(await inspectPdf(await pdf.save())).toMatchObject({ code: 'pdf_unsupported' });
  });

  it('refuses content that is cut off inside another encoding, and accepts it when complete', async () => {
    const compressed = deflateSync('0 g 10 10 50 50 re f '.repeat(3));
    const result = async (data: Uint8Array) => {
      const pdf = await PDFDocument.create();
      const content = new TextEncoder().encode(`${Buffer.from(data).toString('hex')}>`);
      const entries = { Filter: ['ASCIIHexDecode', 'FlateDecode'], Length: content.length };
      pdf.addPage().node.set(PDFName.Contents, pdf.context.register(PDFRawStream.of(pdf.context.obj(entries), content)));
      return inspectPdf(await pdf.save());
    };
    expect(await result(compressed)).toMatchObject({ ok: true });
    expect(await result(compressed.subarray(0, 12))).toMatchObject({ code: 'pdf_unsupported' });
  });

  it('leaves the bytes usable and stops when aborted', async () => {
    const bytes = fixture('text-mixed-sizes.pdf');
    await inspectPdf(bytes);
    expect(await sha256Hex(bytes)).toBe(manifest['text-mixed-sizes.pdf']?.sha256);
    await expect(inspectPdf(bytes, { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
  });
});

describe('openPdf', () => {
  it('gives access to pages and text without taking the bytes', async () => {
    const bytes = fixture('text-mixed-sizes.pdf');
    const pdf = await openPdf(bytes);
    expect(pdf.pageCount).toBe(5);
    expect(pdf.title).toBe('Mixed page sizes');
    expect((await pdf.getPage(2)).getViewport({ scale: 1 })).toMatchObject({ width: 792, height: 612 });
    const { items } = await pdf.getTextContent(1);
    expect(items.map((item) => ('str' in item ? item.str : ''))).toContain('Unique marker bravo');
    expect(await sha256Hex(bytes)).toBe(manifest['text-mixed-sizes.pdf']?.sha256);
    await pdf.destroy();
  });

  it('returns right-to-left text in reading order, whichever way the file lists it', async () => {
    const pdf = await openPdf(fixture('right-to-left.pdf'));
    const { items } = await pdf.getTextContent(0);
    const text = items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
    expect(text.trim()).toBe('המסמך נבדק בשנת 2026 עם PDF viewer חדש\nשורה שנייה בעמוד');
    await pdf.destroy();
  });

  it('rejects a file that is not a PDF', async () => {
    await expect(openPdf(fixture('corrupt.pdf'))).rejects.toThrow();
  });
});

describe('sha256Hex', () => {
  it('matches the published digest of "abc"', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
