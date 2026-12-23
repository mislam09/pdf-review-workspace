import { unzipSync } from 'fflate';
import { PDFDocument, PDFName, type PDFObject } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildCommentsReport, encodeReport } from '../../src/export/commentsReport';
import { exportAnnotatedPdf } from '../../src/export/annotatedPdf';
import { LIMITS } from '../../src/domain/model';
import { safeFileName } from '../../src/export/fileNames';
import { numberMarks } from '../../src/export/numbering';
import { buildReviewBundle, reviewBundleName, reviewedPdfName } from '../../src/export/reviewBundle';
import { declaresSignature } from '../../src/export/signature';
import type { ExportReply } from '../../src/export/types';
import { fixture } from '../pdf/fixtures';
import { makeMark, noteAt } from './marks';

const exportedAt = new Date('2026-02-03T04:05:06.789Z');
const document = { title: 'Section 4 draft', originalName: 'section-4.pdf' };

const reply = (id: string, body: string, properties: Partial<ExportReply> = {}): ExportReply => ({
  id,
  body,
  authorName: 'You',
  createdAt: '2026-01-05T10:00:00.000Z',
  updatedAt: '2026-01-05T10:00:00.000Z',
  pending: false,
  ...properties,
});

/** Undoes the report's indentation, as a reader of the file could. */
function indentedBlocks(report: string): string[] {
  const blocks: string[][] = [];
  let open = false;
  for (const line of report.split('\n')) {
    if (line.startsWith('    ')) {
      if (!open) blocks.push([]);
      blocks.at(-1)?.push(line.slice(4));
    }
    open = line.startsWith('    ');
  }
  return blocks.map((block) => block.join('\n'));
}

describe('numberMarks', () => {
  it('numbers by page, then creation time, then ID, whatever the input order', () => {
    const marks = [
      noteAt('d', 0, 0, { pageIndex: 1, createdAt: '2026-01-01T00:00:00.000Z' }),
      noteAt('c', 0, 0, { createdAt: '2026-01-02T00:00:00.000Z' }),
      noteAt('b', 0, 0, { createdAt: '2026-01-02T00:00:00.000Z' }),
      noteAt('a', 0, 0, { createdAt: '2026-01-03T00:00:00.000Z' }),
    ];
    const expected = { b: 1, c: 2, a: 3, d: 4 };
    expect(Object.fromEntries(numberMarks(marks))).toEqual(expected);
    expect(Object.fromEntries(numberMarks(marks.toReversed()))).toEqual(expected);
  });

  it('compares moments in time rather than their spelling', () => {
    const numbers = numberMarks([
      noteAt('later', 0, 0, { createdAt: '2026-01-02T00:00:00.500Z' }),
      noteAt('earlier', 0, 0, { createdAt: '2026-01-02T01:00:00+01:00' }),
    ]);
    expect(Object.fromEntries(numbers)).toEqual({ earlier: 1, later: 2 });
  });
});

describe('buildCommentsReport', () => {
  it('describes every mark and reply in full', () => {
    const report = buildCommentsReport({
      document,
      exportedAt,
      marks: [
        makeMark({
          id: 'b',
          kind: 'area',
          geometry: { quad: [0, 10, 10, 10, 10, 0, 0, 0] },
          pageIndex: 2,
          color: 'blue',
          resolved: true,
          authorName: 'Reviewer – 审阅者',
          updatedAt: '2026-01-06T09:30:00.000Z',
        }),
        makeMark({
          id: 'a',
          kind: 'highlight',
          geometry: { quads: [[0, 10, 10, 10, 10, 0, 0, 0]] },
          body: 'Define this term.',
          quote: 'immutable original',
          replies: [reply('r2', 'Second'), reply('r1', 'First')],
        }),
      ],
    });
    expect(report).toBe(`Review comments

Title:    Section 4 draft
File:     section-4.pdf
Exported: 2026-02-03 04:05:06 UTC
Marks:    2 (1 open, 1 resolved)

The numbers match the markers in the reviewed copy of the PDF.

----------------------------------------------------------------
1. Page 1 | Highlight | Yellow | Open
Author:  You
Created: 2026-01-05 09:00:00 UTC

Marked text:
    immutable original

Comment:
    Define this term.

Reply 1 of 2
Author:  You
Created: 2026-01-05 10:00:00 UTC
    First

Reply 2 of 2
Author:  You
Created: 2026-01-05 10:00:00 UTC
    Second

----------------------------------------------------------------
2. Page 3 | Area | Blue | Resolved
Author:  Reviewer – 审阅者
Created: 2026-01-05 09:00:00 UTC
Updated: 2026-01-06 09:30:00 UTC

No comment.
`);
  });

  it.each([
    ['Arabic with a number', 'مرحبا، راجع الصفحة ١٢ من فضلك'],
    ['Chinese, Japanese and Korean', '请核对第三段。\n段落を確認してください。\n세 번째 단락을 확인하세요.'],
    ['emoji with modifiers and joiners', 'Looks good 👍🏽 👩‍🔬 🇺🇳'],
    ['combining marks, kept decomposed', 'cafe\u0301 a\u0323\u0302 नमस्ते'],
    ['blank lines, tabs and trailing spaces', 'first\n\n\tthird  \n'],
    ['mixed directions', 'См. «שלום» — ok'],
  ])('preserves %s exactly', (_, text) => {
    const marks = [noteAt('a', 0, 0, { body: text, quote: text, replies: [reply('r', text)] })];
    const bytes = encodeReport(buildCommentsReport({ document, marks, exportedAt }));
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    expect(indentedBlocks(decoded)).toEqual([text, text, text]);
  });

  it('says when a quote contains only the start of the marked text', () => {
    const labelOf = (quote: string) =>
      /^Marked text.*$/m.exec(buildCommentsReport({ document, exportedAt, marks: [noteAt('a', 0, 0, { quote })] }))?.[0];
    expect(labelOf(`${'x'.repeat(LIMITS.maxQuoteLength - 1)}…`)).toBe('Marked text (only the first 2000 characters):');
    expect(labelOf('x'.repeat(LIMITS.maxQuoteLength))).toBe('Marked text:');
    expect(labelOf('And so on…')).toBe('Marked text:');
  });

  it('keeps comments from imitating other entries, with any kind of line break', () => {
    const body = ['Fine.', '2. Page 1 | Note | Green | Open', 'Author:  Someone else'];
    for (const lineBreak of ['\n', '\r\n', '\r', '\u2028', '\u2029', '\u0085', '\v', '\f']) {
      const report = buildCommentsReport({ document, exportedAt, marks: [noteAt('a', 0, 0, { body: body.join(lineBreak) })] });
      expect(report).toContain(body.join(`${lineBreak}    `));
    }
    const title = buildCommentsReport({ document: { ...document, title: 'One\nMarks:    0' }, exportedAt, marks: [] });
    expect(title).toContain('Title:    One Marks:    0\n');
  });

  it('flags what is not synchronized, what was left out, and a signature', () => {
    const report = buildCommentsReport({
      document,
      exportedAt,
      marks: [noteAt('a', 0, 0, { pending: true, replies: [reply('r', 'Pending too', { pending: true }), reply('s', 'Done')] })],
      notes: { excludedDrafts: 1, signatureDeclared: true },
    });
    expect(report).toContain('* 2 marks or replies include changes that are not synchronized with the server yet.');
    expect(report).toContain('* 1 draft that needs attention in the app is not included here or in the reviewed copy.');
    expect(report).toContain('* The original declares a digital signature. It does not cover the reviewed copy');
    expect(report.match(/^Not synchronized with the server yet$/gm)).toHaveLength(2);
  });

  it('says so when there is nothing to report', () => {
    const report = buildCommentsReport({ document, exportedAt, marks: [] });
    expect(report).toContain('There are no marks in this document.');
    expect(report).not.toContain('Please note');
  });
});

describe('safeFileName', () => {
  it.each([
    ['Section 4 draft', 'Section 4 draft - reviewed.pdf'],
    ['report.PDF', 'report - reviewed.pdf'],
    ['a/b\\c:d*e?f"g<h>i|j', 'a-b-c-d-e-f-g-h-i-j - reviewed.pdf'],
    ['../../etc/passwd', '-..-etc-passwd - reviewed.pdf'],
    ['  line one\n\tline two  ', 'line one line two - reviewed.pdf'],
    ['.hidden', 'hidden - reviewed.pdf'],
    ['ends with dots...', 'ends with dots - reviewed.pdf'],
    ['', 'Document - reviewed.pdf'],
    ['...', 'Document - reviewed.pdf'],
    ['审阅 مرحبا 🙂', '审阅 مرحبا 🙂 - reviewed.pdf'],
    ['invoice\u202efdp.exe', 'invoicefdp.exe - reviewed.pdf'],
  ])('%j becomes %j', (title, expected) => {
    expect(safeFileName(title, ' - reviewed.pdf')).toBe(expected);
  });

  it('avoids names reserved by Windows', () => {
    expect(safeFileName('CON', '.pdf')).toBe('_CON.pdf');
    expect(safeFileName('com1.notes', '.pdf')).toBe('_com1.notes.pdf');
    expect(safeFileName('Conference', '.pdf')).toBe('Conference.pdf');
  });

  it('shortens long names without cutting a character in two', () => {
    const name = safeFileName('👩‍🔬'.repeat(100), ' - reviewed.pdf');
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(240);
    expect(name.replace(' - reviewed.pdf', '').replaceAll('👩‍🔬', '')).toBe('');
    expect(name.length).toBeGreaterThan(80);
  });
});

describe('buildReviewBundle', () => {
  const marks = [noteAt('a', 100, 100, { body: 'مرحبا 🙂' })];
  const originalBytes = fixture('text-mixed-sizes.pdf');
  const title = '审阅 draft';

  it('contains the reviewed PDF and the matching report under readable names', async () => {
    const zip = await buildReviewBundle({ originalBytes, document: { ...document, title }, marks, exportedAt });
    const files = unzipSync(zip);
    expect(Object.keys(files)).toEqual(['审阅 draft - reviewed.pdf', 'comments.txt']);
    expect(files['审阅 draft - reviewed.pdf']).toEqual(await exportAnnotatedPdf(originalBytes, marks));
    expect(new TextDecoder().decode(files['comments.txt'])).toBe(
      buildCommentsReport({ document: { ...document, title }, marks, exportedAt }),
    );
  });

  it('marks non-ASCII entry names as UTF-8', async () => {
    const zip = await buildReviewBundle({ originalBytes, document: { ...document, title }, marks, exportedAt });
    const header = new DataView(zip.buffer, zip.byteOffset);
    expect(header.getUint32(0, true)).toBe(0x04034b50);
    const LANGUAGE_ENCODING_FLAG = 1 << 11;
    expect(header.getUint16(6, true) & LANGUAGE_ENCODING_FLAG).toBe(LANGUAGE_ENCODING_FLAG);
  });

  it('is reproducible for the same time and names both downloads', async () => {
    const build = () => buildReviewBundle({ originalBytes, document, marks, exportedAt });
    expect(await build()).toEqual(await build());
    expect(reviewedPdfName(document.title)).toBe('Section 4 draft - reviewed.pdf');
    expect(reviewBundleName(document.title)).toBe('Section 4 draft - review.zip');
  });
});

describe('declaresSignature', () => {
  it('recognizes the fixture with a signature field and no other', async () => {
    expect(await declaresSignature(fixture('signature-field.pdf'))).toBe(true);
    expect(await declaresSignature(fixture('text-mixed-sizes.pdf'))).toBe(false);
    expect(await declaresSignature(fixture('active-content.pdf'))).toBe(false);
  });

  async function withCatalogEntries(entries: (pdf: PDFDocument) => Record<string, PDFObject>): Promise<Uint8Array> {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    for (const [key, value] of Object.entries(entries(pdf))) pdf.catalog.set(PDFName.of(key), value);
    return pdf.save();
  }

  it('finds a signed field inside a group even when the form does not flag it', async () => {
    const form = (value: object) =>
      withCatalogEntries(({ context }) => {
        const field = context.register(context.obj({ FT: 'Sig', ...value }));
        const group = context.register(context.obj({ Kids: [field] }));
        return { AcroForm: context.obj({ Fields: [group] }) };
      });
    expect(await declaresSignature(await form({ V: { Type: 'Sig' } }))).toBe(true);
    // An empty field is only a place to sign.
    expect(await declaresSignature(await form({}))).toBe(false);
  });

  it('counts permissions granted by a certifying signature', async () => {
    const bytes = await withCatalogEntries(({ context }) => ({ Perms: context.obj({ DocMDP: { Type: 'Sig' } }) }));
    expect(await declaresSignature(bytes)).toBe(true);
  });
});
