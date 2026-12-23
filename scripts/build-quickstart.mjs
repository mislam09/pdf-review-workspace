/**
 * Builds client/public/quickstart.pdf, the guide that the empty library offers to open.
 * It is an ordinary PDF with real text, so that a first-time user can try every tool on it.
 *
 *   node scripts/build-quickstart.mjs
 *
 * The output is the same on every run. Text and drawings are original to this project.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const OUTPUT = fileURLToPath(new URL('../client/public/quickstart.pdf', import.meta.url));
const PUBLISHED = new Date('2026-01-05T09:00:00Z');

const PAGE = { width: 612, height: 792 };
const MARGIN = 72;
const TOP_MARGIN = 58;
const FOOTER = 40;
const COLUMN = PAGE.width - 2 * MARGIN;

const hex = (value) => {
  const channel = (shift) => ((value >> shift) & 0xff) / 255;
  return rgb(channel(16), channel(8), channel(0));
};
const INK = hex(0x1b2126);
const MUTED = hex(0x56616b);
const LINE = hex(0xd5dade);
const ACCENT = hex(0x0b5c6b);
const ACCENT_SOFT = hex(0xe3eff1);
const WHITE = hex(0xffffff);
// The same colors as the marks in the app; see client/src/pdf/markLayout.ts.
const YELLOW = hex(0xf5d547);
const BLUE = hex(0x7bb3f0);
const BLUE_EDGE = hex(0x2b67ab);
const PINK = hex(0xf29ac0);
const PINK_EDGE = hex(0xb03a71);

const pdf = await PDFDocument.create({ updateMetadata: false });
pdf.setTitle('PDF Review Workspace: quickstart', { showInWindowTitleBar: true });
pdf.setSubject('How to mark, discuss and export a PDF');
pdf.setLanguage('en');
pdf.setCreator('PDF Review Workspace');
pdf.setProducer('PDF Review Workspace');
pdf.setCreationDate(PUBLISHED);
pdf.setModificationDate(PUBLISHED);

const regular = await pdf.embedFont(StandardFonts.Helvetica);
const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

function wrap(text, font, size, width) {
  const lines = [];
  for (const word of text.split(' ')) {
    const longer = lines.length > 0 ? `${lines.at(-1)} ${word}` : word;
    if (lines.length > 0 && font.widthOfTextAtSize(longer, size) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** Writes from the top of a page downwards. `y` is the bottom edge of what has been set so far. */
class PageWriter {
  constructor(number) {
    this.page = pdf.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - TOP_MARGIN;
    this.page.drawText('PDF Review Workspace', { x: MARGIN, y: FOOTER, size: 9, font: regular, color: MUTED });
    const label = `Page ${number} of 3`;
    const x = PAGE.width - MARGIN - regular.widthOfTextAtSize(label, 9);
    this.page.drawText(label, { x, y: FOOTER, size: 9, font: regular, color: MUTED });
  }

  text(content, { font = regular, size = 11, leading = 15.5, color = INK, x = MARGIN, width = COLUMN } = {}) {
    for (const line of wrap(content, font, size, width)) {
      this.y -= leading;
      // Centers the letters in their line, so that boxes around text look evenly padded.
      this.page.drawText(line, { x, y: this.y + (leading - size * 0.7) / 2, size, font, color });
    }
  }

  space(height) {
    this.y -= height;
  }

  title(content) {
    this.text(content, { font: bold, size: 26, leading: 32 });
    this.space(10);
  }

  lead(content) {
    this.text(content, { size: 13, leading: 19, color: MUTED });
    this.space(14);
  }

  heading(content) {
    this.space(16);
    this.text(content, { font: bold, size: 14, leading: 20 });
    this.space(4);
  }

  paragraph(content) {
    this.text(content);
    this.space(8);
  }

  /** A term with its explanation indented beside it, and an optional picture in front. */
  entry(term, content, drawIcon) {
    const indent = drawIcon ? 34 : 0;
    const top = this.y;
    this.text(term, { font: bold, x: MARGIN + indent, width: COLUMN - indent });
    this.text(content, { x: MARGIN + indent, width: COLUMN - indent });
    drawIcon?.(this.page, MARGIN, top - 16);
    this.space(8);
  }

  /** An invitation to try something on this page. */
  exercise(content) {
    const padding = 12;
    const inset = { x: MARGIN + padding + 6, width: COLUMN - 2 * padding - 6 };
    const height = (wrap(content, regular, 11, inset.width).length + 1) * 15.5 + 2 * padding;
    this.space(10);
    this.page.drawRectangle({ x: MARGIN, y: this.y - height, width: COLUMN, height, color: ACCENT_SOFT });
    this.page.drawRectangle({ x: MARGIN, y: this.y - height, width: 3, height, color: ACCENT });
    this.space(padding);
    this.text('Try it here', { font: bold, color: ACCENT, ...inset });
    this.text(content, inset);
    this.space(padding + 8);
  }
}

function highlightIcon(page, x, y) {
  page.drawRectangle({ x, y: y - 1, width: 22, height: 11, color: YELLOW, opacity: 0.6 });
  page.drawText('Text', { x: x + 1.5, y: y + 1.5, size: 9, font: bold, color: INK });
}

function areaIcon(page, x, y) {
  page.drawRectangle({ x: x + 1, y: y - 3, width: 20, height: 14, color: BLUE, opacity: 0.25, borderColor: BLUE_EDGE, borderWidth: 1.5 });
}

function noteIcon(page, x, y) {
  page.drawCircle({ x: x + 11, y: y + 4, size: 8, color: PINK, borderColor: PINK_EDGE, borderWidth: 1 });
  page.drawText('1', { x: x + 8.6, y: y + 0.8, size: 9, font: bold, color: INK });
}

/* ------------------------------------------------------------------------------ page 1 */

const first = new PageWriter(1);
first.title('Review a PDF, keep the original');
first.lead(
  'Mark up a document, discuss it, and export a copy with the marks. This guide is a PDF like any other, so you can try everything on it.',
);
first.heading('What the app does');
first.paragraph(
  'Open a PDF and place marks on its pages. Each mark can carry a comment and replies. The app stores the marks beside the document and never inside it, so the file you opened stays exactly as it was. You can download that original again at any time.',
);
first.paragraph(
  'You do not need an account to work on your own. Documents and marks are saved in this browser, on this device, and nothing is uploaded unless you choose to share a document.',
);
first.heading('Three kinds of marks');
first.entry('Highlight', 'Marks a passage of text, across as many lines as you select.', highlightIcon);
first.entry('Area', 'Marks any rectangle on the page. Use it for figures, tables and scanned pages.', areaIcon);
first.entry('Note', 'Pins a comment to one spot on the page.', noteIcon);
first.exercise(
  'Choose the highlight tool and drag across this sentence. A numbered mark appears on the page, and the same number appears beside it in the list of comments.',
);
first.heading('Find your way around');
first.paragraph(
  'Go from page to page with the page controls, or search to jump straight to a word. Search ignores capital letters and accents, and it finds phrases that continue on the next line.',
);

/* ------------------------------------------------------------------------------ page 2 */

const second = new PageWriter(2);
second.title('Mark and discuss');
second.lead('Pick a tool and a color, then mark the page. Select a mark at any time to read or continue its discussion.');

/** A sheet of paper with a few lines of text on it. */
function drawSheet(page, x, y, { width = 84, height = 108, lines = true } = {}) {
  page.drawRectangle({ x, y, width, height, color: WHITE, borderColor: MUTED, borderWidth: 1 });
  if (!lines) return;
  [0.78, 0.6, 0.72, 0.5, 0.7, 0.42].forEach((share, index) => {
    page.drawRectangle({ x: x + 10, y: y + height - 20 - index * 14, width: width * share, height: 4, color: LINE });
  });
}

function drawMarks(page, x, y) {
  page.drawRectangle({ x: x + 8, y: y + 71, width: 54, height: 8, color: YELLOW, opacity: 0.6 });
  page.drawRectangle({ x: x + 8, y: y + 28, width: 46, height: 22, color: BLUE, opacity: 0.25, borderColor: BLUE_EDGE, borderWidth: 1.5 });
  page.drawCircle({ x: x + 68, y: y + 18, size: 7, color: PINK, borderColor: PINK_EDGE, borderWidth: 1 });
}

{
  const { page } = second;
  const height = 192;
  const bottom = second.y - height;
  page.drawRectangle({ x: MARGIN, y: bottom, width: COLUMN, height, color: hex(0xf5f6f7), borderColor: LINE, borderWidth: 1 });
  const sheetY = bottom + 56;
  const columns = [MARGIN + 36, MARGIN + 192, MARGIN + 348];
  const captions = [
    ['Original', 'never changed'],
    ['Marks', 'stored separately'],
    ['Annotated PDF', 'made when you export'],
  ];
  drawSheet(page, columns[0], sheetY);
  drawSheet(page, columns[1], sheetY, { lines: false });
  drawMarks(page, columns[1], sheetY);
  drawSheet(page, columns[2], sheetY);
  drawMarks(page, columns[2], sheetY);
  captions.forEach(([name, detail], index) => {
    const center = columns[index] + 42;
    page.drawText(name, { x: center - bold.widthOfTextAtSize(name, 11) / 2, y: bottom + 32, size: 11, font: bold, color: INK });
    page.drawText(detail, { x: center - regular.widthOfTextAtSize(detail, 9.5) / 2, y: bottom + 17, size: 9.5, font: regular, color: MUTED });
  });
  const middle = sheetY + 54;
  const stroke = { thickness: 2, color: ACCENT };
  const [plus, equals] = [(columns[0] + 84 + columns[1]) / 2, (columns[1] + 84 + columns[2]) / 2];
  page.drawLine({ start: { x: plus - 8, y: middle }, end: { x: plus + 8, y: middle }, ...stroke });
  page.drawLine({ start: { x: plus, y: middle - 8 }, end: { x: plus, y: middle + 8 }, ...stroke });
  page.drawLine({ start: { x: equals - 8, y: middle + 4 }, end: { x: equals + 8, y: middle + 4 }, ...stroke });
  page.drawLine({ start: { x: equals - 8, y: middle - 4 }, end: { x: equals + 8, y: middle - 4 }, ...stroke });
  second.y = bottom;
}
second.space(6);
second.text('Figure 1. The original and the marks only come together in the copy you export.', { size: 9.5, leading: 14, color: MUTED });
second.exercise(
  'Choose the area tool and drag a rectangle around one of the sheets in Figure 1. Press Escape before you let go to cancel. Then choose the note tool and click an empty spot on the page.',
);
second.heading('Work through comments');
second.entry('Comment and reply', 'Select a mark to open it in the list, write a comment, and add replies below it.');
second.entry('Resolve', 'Close a discussion when it is settled. It stays available, and you can reopen it. Show only unresolved discussions to see what is left.');
second.entry('Edit or delete', 'You can change or remove your own marks, comments and replies.');

/* ------------------------------------------------------------------------------ page 3 */

const third = new PageWriter(3);
third.title('Work offline and export');
third.lead('Once the Documents page says that the application is ready to work offline, reading, marking and exporting also work without a connection.');
third.heading('Where your work is kept');
third.paragraph(
  'Local documents exist only in this browser profile. Clearing the browser\u2019s site data deletes them, and another browser or device does not have them. Export a copy of anything you want to keep.',
);
third.heading('What you can take away');
third.entry('Original', 'The file you opened, unchanged.');
third.entry(
  'Annotated PDF',
  'A copy with the marks drawn onto its pages and numbered. Its text can still be selected. The marks become part of the page, so other programs cannot edit them as comments.',
);
third.entry(
  'Review bundle',
  'A ZIP file with the annotated PDF and comments.txt. The text file lists every comment and reply under the number that its mark has on the page.',
);
third.exercise('Export the review bundle of this guide. Then open both files and compare the numbers of the marks you made.');
third.heading('Good to know');
third.entry('Supported files', 'PDFs of up to 25 MiB and 250 pages that are not encrypted or protected with a password.');
third.entry('Scanned pages', 'The app does not recognize text in images. Use areas and notes on scans.');
third.entry('Signed files', 'A digital signature is not valid in the annotated PDF. The original keeps its signature.');
third.entry(
  'Sharing',
  'Inviting other people needs the full application on a server and an account there. Sharing uploads the document and its marks to that server.',
);

for (const [index, { y }] of [first, second, third].entries()) {
  if (y < FOOTER + 20) throw new Error(`Page ${index + 1} runs into its footer (${y.toFixed(1)} pt)`);
}
writeFileSync(OUTPUT, await pdf.save());
