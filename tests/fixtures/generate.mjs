/**
 * Generates every PDF used by the automated tests, plus manifest.json with the known
 * position of each piece of text in PDF user space (`npm run fixtures`). Output is
 * deterministic except for the two encrypted files, whose random salts would change on
 * every run; those are kept once they exist. Delete them to regenerate.
 *
 * All content is written for this project. There is no third-party or personal material.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, degrees, rgb } from 'pdf-lib';
import { PDFDocument as EncryptablePDFDocument } from '@cantoo/pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'pdf');
mkdirSync(outDir, { recursive: true });

const FIXED_DATE = new Date('2026-01-05T09:00:00Z');
const manifest = {};

async function newDocument(title) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(title);
  pdf.setAuthor('PDF Review Workspace test fixtures');
  pdf.setProducer('PDF Review Workspace fixture generator');
  pdf.setCreator('tests/fixtures/generate.mjs');
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  return pdf;
}

function record(name, bytes, extra = {}) {
  const buffer = Buffer.from(bytes);
  writeFileSync(join(outDir, name), buffer);
  manifest[name] = {
    sizeBytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    ...extra,
  };
}

/** Draws text and returns its user-space box, using the font's own metrics. */
function drawKnownText(page, font, text, x, y, size, rotate = 0) {
  page.drawText(text, { x, y, size, font, color: rgb(0.1, 0.1, 0.12), rotate: degrees(rotate) });
  // Measured letter by letter: measuring the whole string includes kerning, which drawText does not apply.
  const width = [...text].reduce((sum, letter) => sum + font.widthOfTextAtSize(letter, size), 0);
  return { text, x, y, size, rotate, width };
}

/** Truecolor PNG without any image library, so the scanned-page fixture needs no source photo. */
function makePng(width, height, pixel) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PARAGRAPH = [
  'A review mark is stored separately from the page it refers to.',
  'The original file never changes, so its checksum stays the same',
  'however many comments are added. Each mark keeps the corners of',
  'the text it covers in page coordinates rather than screen pixels.',
];

/** Five pages with different sizes, including landscape. Every page has unique searchable text. */
async function textMixedSizes() {
  const pdf = await newDocument('Mixed page sizes');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const sizes = [[612, 792], [595.28, 841.89], [792, 612], [420, 595], [900, 1200]];
  const pages = sizes.map(([w, h], i) => {
    const page = pdf.addPage([w, h]);
    const items = [drawKnownText(page, bold, `Fixture page ${i + 1}`, 60, h - 80, 20)];
    PARAGRAPH.forEach((line, n) => items.push(drawKnownText(page, font, line, 60, h - 120 - n * 18, 11)));
    items.push(drawKnownText(page, font, `Unique marker ${['alpha', 'bravo', 'charlie', 'delta', 'echo'][i]}`, 60, 60, 12));
    return { rotate: 0, mediaBox: [0, 0, w, h], cropBox: [0, 0, w, h], items };
  });
  record('text-mixed-sizes.pdf', await pdf.save({ useObjectStreams: false }), { pageCount: 5, pages });
}

/**
 * Pages at /Rotate 0, 90, 180 and 270 with a CropBox that does not start at the origin,
 * and one page whose MediaBox itself has a non-zero (negative) origin. Text is drawn so
 * that it reads upright once the rotation is applied.
 */
async function rotatedCropped() {
  const pdf = await newDocument('Rotated and cropped pages');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = [];
  const media = [0, 0, 612, 792];
  const crop = [50, 70, 550, 730];
  for (const rotate of [0, 90, 180, 270]) {
    const page = pdf.addPage([612, 792]);
    page.setCropBox(crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]);
    page.setRotation(degrees(rotate));
    const origin = {
      0: (n) => [90, 640 - n * 24],
      90: (n) => [130 + n * 24, 110],
      180: (n) => [510, 160 + n * 24],
      270: (n) => [470 - n * 24, 690],
    }[rotate];
    const lines = [`Rotation ${rotate} heading`, `Second line at ${rotate}`, `Third line at ${rotate}`];
    const items = lines.map((line, n) => drawKnownText(page, font, line, ...origin(n), 14, rotate));
    // A one-point frame just inside the crop box makes misplacement visible in renders.
    page.drawRectangle({ x: crop[0] + 6, y: crop[1] + 6, width: crop[2] - crop[0] - 12, height: crop[3] - crop[1] - 12, borderWidth: 1, borderColor: rgb(0.6, 0.6, 0.65) });
    pages.push({ rotate, mediaBox: media, cropBox: crop, items });
  }
  const offset = pdf.addPage([500, 500]);
  offset.setMediaBox(-100, -50, 500, 500);
  offset.setCropBox(-100, -50, 500, 500);
  const items = [drawKnownText(offset, font, 'Negative origin page', -60, 380, 16), drawKnownText(offset, font, 'Text left of the zero line', -90, 200, 12)];
  pages.push({ rotate: 0, mediaBox: [-100, -50, 400, 450], cropBox: [-100, -50, 400, 450], items });
  record('rotated-cropped.pdf', await pdf.save({ useObjectStreams: false }), { pageCount: 5, pages });
}

/** One page that is only an image, standing in for a scan. There is no text to extract. */
async function imageOnly() {
  const pdf = await newDocument('Image-only page');
  const page = pdf.addPage([612, 792]);
  const width = 306;
  const height = 396;
  const png = makePng(width, height, (x, y) => {
    const inBlock = x > 40 && x < 140 && y > 60 && y < 120;
    const textRow = y > 150 && y < 330 && Math.floor(y / 6) % 3 === 0 && x > 40 && x < 40 + ((y * 37) % 90) + 130;
    if (inBlock) return [58, 92, 138];
    if (textRow) return [70, 70, 74];
    return [246, 244, 238];
  });
  const image = await pdf.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  record('image-only.pdf', await pdf.save({ useObjectStreams: false }), {
    pageCount: 1,
    pages: [{ rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [], block: [82, 554, 278, 670] }],
  });
}

async function pageCountDocument(count) {
  const pdf = await newDocument(`${count} pages`);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < count; i++) pdf.addPage([300, 200]).drawText(`Page ${i + 1} of ${count}`, { x: 30, y: 100, size: 14, font });
  record(`pages-${count}.pdf`, await pdf.save(), { pageCount: count });
}

/** Contains document-level JavaScript and a launch-style link. Neither may ever run. */
async function activeContent() {
  const pdf = await newDocument('Active content');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('This file contains a script and a link that must not run.', { x: 60, y: 700, size: 13, font });
  pdf.addJavaScript('open', 'app.alert("script ran"); this.submitForm("http://127.0.0.1:9/leak");');
  const link = pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [60, 640, 300, 660], Border: [0, 0, 1],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('http://127.0.0.1:9/link') },
  });
  page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(link)]));
  record('active-content.pdf', await pdf.save({ useObjectStreams: false }), { pageCount: 1 });
}

/** Declares a signature field (SigFlags 3) so the export warning can be exercised. It is not a real signature. */
async function signatureField() {
  const pdf = await newDocument('Signature field');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('This page declares a signature field.', { x: 60, y: 700, size: 13, font });
  const field = pdf.context.register(pdf.context.obj({
    FT: 'Sig', Type: 'Annot', Subtype: 'Widget', T: PDFString.of('Signature1'), F: 132, Rect: [60, 600, 260, 650], P: page.ref,
  }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([field]));
  pdf.catalog.set(PDFName.of('AcroForm'), pdf.context.obj({ Fields: [field], SigFlags: 3 }));
  record('signature-field.pdf', await pdf.save({ useObjectStreams: false }), { pageCount: 1 });
}

/** Password protection is applied with a test-only fork; the application itself never encrypts files. */
async function encrypted() {
  for (const [name, options] of [
    ['encrypted-user-password.pdf', { userPassword: 'fixture-user', ownerPassword: 'fixture-owner' }],
    ['encrypted-owner-only.pdf', { userPassword: '', ownerPassword: 'fixture-owner' }],
  ]) {
    const existing = join(outDir, name);
    if (existsSync(existing)) {
      record(name, readFileSync(existing), { pageCount: 1, encrypted: true });
      continue;
    }
    const pdf = await EncryptablePDFDocument.create({ updateMetadata: false });
    pdf.setCreationDate(FIXED_DATE);
    pdf.setModificationDate(FIXED_DATE);
    pdf.addPage([612, 792]).drawText('Encrypted fixture', { x: 60, y: 700, size: 14 });
    pdf.encrypt({ ...options, permissions: { modifying: false } });
    record(name, await pdf.save({ useObjectStreams: false }), { pageCount: 1, encrypted: true });
  }
}

async function broken() {
  const pdf = await newDocument('Truncated');
  pdf.addPage([612, 792]).drawText('Truncated fixture', { x: 60, y: 700, size: 14 });
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  // Keep a plausible header, then replace everything that follows with noise.
  const noise = Buffer.alloc(2048);
  for (let i = 0, s = 12345; i < noise.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    noise[i] = s & 0xff;
  }
  record('corrupt.pdf', Buffer.concat([bytes.subarray(0, 9), noise]), { invalid: true });
  record('not-a-pdf.pdf', Buffer.from('This is a plain text file with a .pdf name.\n'), { invalid: true });
  record('empty.pdf', Buffer.alloc(0), { invalid: true });
}

/**
 * Pages whose content leaves something open or is damaged, as cut-off files and careless
 * producers leave it. Readers show such pages without complaint, but would misplace or hide
 * whatever is appended. Each page has three known lines.
 */
async function unfinishedContent() {
  const pdf = await newDocument('Unfinished page content');
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const layer = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Hidden layer') }));
  pdf.catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
  const pages = [];

  /** `scale` and `offset` describe the coordinate system that is in effect for the text. */
  const addPage = (write, { scale = 1, offset = 0, damage = (data) => data } = {}) => {
    const page = pdf.addPage([400, 500]);
    page.node.set(PDFName.Resources, context.obj({ Font: { F1: font.ref }, Properties: { L1: layer } }));
    const number = pages.length + 1;
    const items = ['First', 'Second', 'Third'].map((name, n) => {
      const text = `${name} line of page ${number}`;
      const [x, y, size] = [60, 420 - n * 26, 14];
      return {
        text, x: x * scale + offset, y: y * scale + offset, size: size * scale, rotate: 0,
        width: Math.round(font.widthOfTextAtSize(text, size) * scale * 1000) / 1000,
        source: `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`,
      };
    });
    const content = deflateSync(Buffer.from(write(items.map(({ source }) => source)), 'latin1'), { level: 9 });
    const data = damage(content);
    page.node.set(PDFName.Contents, context.register(PDFRawStream.of(context.obj({ Filter: 'FlateDecode', Length: data.length }), data)));
    pages.push({
      rotate: 0, mediaBox: [0, 0, 400, 500], cropBox: [0, 0, 400, 500],
      items: items.map(({ source: _, ...item }) => item),
    });
  };

  const halved = { scale: 0.5, offset: 30 };
  const HALVE = '0.5 0 0 0.5 30 30 cm\n';
  // Readers ignore the second Q. It must not undo the scaling once the content is enclosed.
  addPage(([first, ...rest]) => `${HALVE}${first}q Q Q\n${rest.join('')}`, halved);
  addPage((lines) => `${lines.join('')}/OC /L1 BDC q\n`);
  const filler = Array.from({ length: 400 }, (_, n) => `0.${(n * 7919) % 1009} g`).join('\n');
  addPage((lines) => `q ${HALVE}q ${lines.join('')}${filler}`, { ...halved, damage: (data) => data.subarray(0, data.length * 0.6) });
  addPage((lines) => `${lines.join('')}BT /F1 14 Tf 60 200 Td [(cut off`);
  addPage((lines) => `${lines.join('')}q 40 0 0 40 60 100 cm BI /W 40 /H 40 /BPC 8 /CS /G ID \x00\x7f`);
  record('unfinished-content.pdf', await pdf.save({ useObjectStreams: false }), { pageCount: pages.length, pages });
}

/**
 * Hebrew text as producers write it: the runs of the first line from left to right, those of
 * the second from right to left and without spaces. No Hebrew font is included, so the
 * letters look Latin, but the file declares which Hebrew letters they stand for.
 */
async function rightToLeft() {
  const pdf = await newDocument('Right-to-left text');
  const { context } = pdf;
  const latin = await pdf.embedFont(StandardFonts.Courier);
  const FIRST_CODE = 0x41;
  const ALEF = 0x5d0;
  const hex = (value, length) => value.toString(16).padStart(length, '0');
  const mappings = Array.from({ length: 27 }, (_, n) => `<${hex(FIRST_CODE + n, 2)}> <${hex(ALEF + n, 4)}>`);
  const toUnicode = context.register(context.flateStream([
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CMapName /Hebrew def /CMapType 2 def',
    '1 begincodespacerange <00> <FF> endcodespacerange',
    `${mappings.length} beginbfchar ${mappings.join(' ')} endbfchar`,
    'endcmap end end',
  ].join('\n')));
  const hebrew = context.register(context.obj({
    Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier', FirstChar: 32, LastChar: 127, Widths: Array(96).fill(600), ToUnicode: toUnicode,
  }));
  const page = pdf.addPage([400, 300]);
  page.node.set(PDFName.Resources, context.obj({ Font: { F1: latin.ref, H: hebrew } }));

  const size = 14;
  const advance = size * 0.6;
  const isHebrew = (word) => /[\u05d0-\u05ea]/.test(word);
  /** Places the parts of a line, given in reading order, leftwards from the right margin. */
  const layOut = (parts, y) => {
    let right = 340;
    return parts.flatMap((part) => {
      let x = right - part.length * advance;
      right = x - advance;
      // The words of a phrase in Latin letters follow each other from left to right.
      return part.split(' ').map((text) => {
        const item = { text, x: Math.round(x * 1000) / 1000, y, size, rotate: 0, width: Math.round(text.length * advance * 1000) / 1000 };
        x += (text.length + 1) * advance;
        return item;
      });
    });
  };
  const write = ({ text, x, y }) => {
    const shown = isHebrew(text)
      ? [...text].reverse().map((letter) => String.fromCharCode(letter.charCodeAt(0) - ALEF + FIRST_CODE)).join('')
      : text;
    return `BT /${isHebrew(text) ? 'H' : 'F1'} ${size} Tf ${x} ${y} Td (${shown}) Tj ET`;
  };
  const first = layOut(['המסמך', 'נבדק', 'בשנת', '2026', 'עם', 'PDF viewer', 'חדש'], 220);
  const second = layOut(['שורה', 'שנייה', 'בעמוד'], 190);
  page.node.set(PDFName.Contents, context.register(context.flateStream([...first.toSorted((a, b) => a.x - b.x), ...second].map(write).join('\n'))));
  record('right-to-left.pdf', await pdf.save({ useObjectStreams: false }), {
    pageCount: 1,
    pages: [{ rotate: 0, mediaBox: [0, 0, 400, 300], cropBox: [0, 0, 400, 300], items: [...first, ...second] }],
  });
}

/**
 * One page with more lines than one highlight can have, and more text than its quote can. The
 * manifest lists its first, 150th and last line.
 */
async function denseLines() {
  const pdf = await newDocument('Dense lines');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  const items = Array.from({ length: 210 }, (_, n) =>
    drawKnownText(page, font, `Row ${n + 1} of a very long list`, 60, 760 - n * 3.5, 3));
  record('dense-lines.pdf', await pdf.save({ useObjectStreams: false }), {
    pageCount: 1,
    pages: [{ rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [items[0], items[149], items.at(-1)] }],
  });
}

/**
 * A valid file followed by a second version of its page, as an interrupted save leaves it. The
 * file's own index still names the first version, but a program that reads the file from start
 * to end takes the last one.
 */
async function staleRevision() {
  const pdf = await newDocument('Stale revision');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('This is the version of the page that counts.', { x: 60, y: 700, size: 13, font });
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  const { objectNumber } = page.ref;
  const leftover = `${objectNumber} 0 obj\n<< /Type /Page /Parent ${pdf.catalog.get(PDFName.of('Pages'))} /MediaBox [0 0 300 300] >>\nendobj\n`;
  record('stale-revision.pdf', Buffer.concat([bytes, Buffer.from(leftover, 'latin1')]), { pageCount: 1 });
}

await textMixedSizes();
await rotatedCropped();
await imageOnly();
await pageCountDocument(250);
await pageCountDocument(251);
await activeContent();
await signatureField();
await unfinishedContent();
await rightToLeft();
await denseLines();
await staleRevision();
await encrypted();
await broken();
writeFileSync(join(here, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${Object.keys(manifest).length} fixtures to ${outDir}`);
