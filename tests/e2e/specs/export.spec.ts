import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { expect, test } from '@playwright/test';
import { expectAreaBetween, expectNoTintAround, expectYellowOver, onRenderedPage, onScreen } from '../support/alignment';
import { fixturePage, onText, textItem, toDisplayed, type TextItem } from '../support/geometry';
import { readNumber } from '../support/numbers';
import { fixturePath, fixtures, readWithPdfium, sha256 } from '../support/pdf';
import { clientReview } from '../support/storage';
import { openPdf } from '../support/viewer';

const COMMENT = 'Größe prüfen – 図を確認してください。\nПроверьте подпись. راجع هذا السطر. 👩‍🔬 é ≠ é';
const REPLY = 'Erledigt ✓ — 完了しました';

test('E04 the export keeps the original pages and puts numbered marks where they belong', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'rotated-cropped.pdf');
  const document = fixtures['rotated-cropped.pdf'];
  for (const pageIndex of [0, 1, 2, 3]) {
    await viewer.goToPage(pageIndex + 1);
    const fixture = fixturePage(document, pageIndex);
    await viewer.highlight(fixture, textItem(fixture, 0), textItem(fixture, 2));
  }
  await viewer.goToPage(2);
  const turned = fixturePage(document, 1);
  const note = await viewer.addNote(turned, [400, 400], 'placeholder', 'Blue');
  await viewer.comment(note, COMMENT);
  await viewer.reply(note, REPLY);
  await (await viewer.openThread(note)).getByRole('button', { name: 'Resolve' }).click();
  await viewer.goToPage(4);
  await viewer.drawArea(fixturePage(document, 3), [150, 200], [350, 400], 'Pink');

  const { bytes } = await viewer.exportAs('Annotated PDF');
  const before = await readWithPdfium(readFileSync(fixturePath('rotated-cropped.pdf')));
  const after = await readWithPdfium(bytes);
  expect(after.map(({ width, height }) => [width, height])).toEqual(before.map(({ width, height }) => [width, height]));
  // Numbers are drawn as shapes, so the text of the document is exactly what it was.
  expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));

  for (const pageIndex of [0, 1, 2, 3]) {
    const fixture = fixturePage(document, pageIndex);
    const colorAt = onRenderedPage(fixture, after[pageIndex]!);
    expectYellowOver(colorAt, fixture.items);
    expectNoTintAround(colorAt, textItem(fixture, 0), textItem(fixture, 2));
  }
  const last = fixturePage(document, 3);
  expectAreaBetween(onRenderedPage(last, before[3]!), onRenderedPage(last, after[3]!), [150, 400], [350, 200]);
  const untouched = after[4]!;
  const reference = before[4]!;
  let differences = 0;
  for (let y = 0; y < untouched.height; y += 3) {
    for (let x = 0; x < untouched.width; x += 3) {
      if (untouched.pixel(x, y).join() !== reference.pixel(x, y).join()) differences += 1;
    }
  }
  expect(differences, 'changed pixels on a page without marks').toBe(0);

  // The pin is a disc of 9 points around the anchor. Its rim is blue, whatever number it holds.
  const [across, down] = toDisplayed(turned, [400, 400]);
  const pinned = after[1]!;
  const scale = pinned.width / 660;
  for (const [dx, dy] of [[-7, 0], [7, 0], [0, -7], [0, 7]] as const) {
    const [red, , blue] = pinned.pixel(across * pinned.width + dx * scale, down * pinned.height + dy * scale);
    expect(blue - red).toBeGreaterThan(60);
  }

  const bundle = unzipSync((await viewer.exportAs('Review bundle (ZIP)')).bytes);
  const report = new TextDecoder('utf-8', { fatal: true }).decode(bundle['comments.txt']);
  // Marks are numbered by page and then by age, and the report describes each of them.
  const entries = [...report.matchAll(/^(\d+)\. (Page \d+ \| \w+ \| \w+ \| \w+)$/gm)].map(([, number, rest]) => `${number}: ${rest}`);
  expect(entries).toEqual([
    '1: Page 1 | Highlight | Yellow | Open',
    '2: Page 2 | Highlight | Yellow | Open',
    '3: Page 2 | Note | Blue | Resolved',
    '4: Page 3 | Highlight | Yellow | Open',
    '5: Page 4 | Highlight | Yellow | Open',
    '6: Page 4 | Area | Pink | Open',
  ]);
  for (const line of [...COMMENT.split('\n'), REPLY]) expect(report).toContain(line);
  await viewer.goToPage(2);
  await expect(viewer.mark(note)).toHaveAttribute('data-mark-number', '3');
  await expect(viewer.thread(note)).toHaveAttribute('data-number', '3');

  expect(sha256((await viewer.downloadOriginal()).bytes)).toBe(document?.sha256);
});

test('E04 every pin shows the number under which the report describes it', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'rotated-cropped.pdf');
  const document = fixtures['rotated-cropped.pdf'];
  const spots = [0, 1].flatMap((pageIndex) =>
    [360, 440, 520].flatMap((y) => [260, 420].map((x) => ({ pageIndex, at: [x, y] as const, text: `Page ${pageIndex + 1}, ${x} by ${y}` }))),
  );
  for (const { pageIndex, at, text } of spots) {
    await viewer.goToPage(pageIndex + 1);
    await viewer.addNote(fixturePage(document, pageIndex), at, text);
  }

  const bundle = unzipSync((await viewer.exportAs('Review bundle (ZIP)')).bytes);
  const report = new TextDecoder().decode(bundle['comments.txt']);
  const reported = spots.map(({ text }) => Number(new RegExp(`^(\\d+)\\. Page (?:(?!^\\d+\\. )[^])*?${text}$`, 'm').exec(report)?.[1]));
  expect(reported).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  const [exported] = Object.entries(bundle).filter(([name]) => name.endsWith('.pdf'));
  const scale = 4;
  const rendered = await readWithPdfium(exported![1], scale);
  const drawn = spots.map(({ pageIndex, at }) => {
    const [across, down] = toDisplayed(fixturePage(document, pageIndex), at);
    const paper = rendered[pageIndex]!;
    return readNumber(paper, { x: across * paper.width, y: down * paper.height }, 7.5 * scale, 12);
  });
  expect(drawn).toEqual(reported);
});

test('E04 marks stay in place on pages whose content is damaged or never finished', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'unfinished-content.pdf');
  const document = fixtures['unfinished-content.pdf'];
  const pages = [0, 1, 2, 3, 4].map((pageIndex) => fixturePage(document, pageIndex));
  for (const [pageIndex, fixture] of pages.entries()) {
    await viewer.goToPage(pageIndex + 1);
    await viewer.highlight(fixture, textItem(fixture, 0), textItem(fixture, 2));
    expectYellowOver(await onScreen(viewer, fixture), fixture.items);
  }
  const { bytes } = await viewer.exportAs('Annotated PDF');
  const before = await readWithPdfium(readFileSync(fixturePath('unfinished-content.pdf')));
  const after = await readWithPdfium(bytes);
  expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));
  for (const [pageIndex, fixture] of pages.entries()) {
    const colorAt = onRenderedPage(fixture, after[pageIndex]!);
    expectYellowOver(colorAt, fixture.items);
    expectNoTintAround(colorAt, textItem(fixture, 0), textItem(fixture, 2));
  }
});

test('E04 a passage that is too long for one highlight is refused, and a shortened quote says so', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'dense-lines.pdf');
  const fixture = fixturePage(fixtures['dense-lines.pdf'], 0);
  const [first, middle, last] = [0, 1, 2].map((index) => textItem(fixture, index)) as [TextItem, TextItem, TextItem];
  await page.getByRole('button', { name: 'Fit page' }).click();
  await viewer.ready();

  // All 210 lines are more than the 200 that a highlight can have. Marking only some would mislead.
  await viewer.chooseTool('Highlight text');
  const from = await viewer.locate(fixture, onText(first, 0.004));
  const to = await viewer.locate(fixture, onText(last, 0.996));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText('This selection has too many lines for one highlight.')).toBeVisible();
  expect((await clientReview(page, viewer.documentId)).marks).toEqual([]);

  await viewer.highlight(fixture, first, middle);
  const bundle = unzipSync((await viewer.exportAs('Review bundle (ZIP)')).bytes);
  // The lines are three pixels high at this size, so the pointer may hit the one below.
  expect(new TextDecoder().decode(bundle['comments.txt'])).toMatch(
    /\nMarked text \(only the first 2000 characters\):\n {4}Row [12] of a very long list Row [23] .*…\n/,
  );
});

test('E04 exporting a file that declares a signature says what happens to it', async ({ page }) => {
  await page.goto('/');
  await openPdf(page, 'signature-field.pdf');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export review' }).click();
  await expect(page.getByRole('dialog').getByText(/signature will not be valid/)).toBeVisible();
});

test('E04 a scanned page keeps its picture and gets the area where it was drawn', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'image-only.pdf');
  const scan = fixturePage(fixtures['image-only.pdf'], 0);
  // Partly on the dark block of the picture and partly on paper.
  await viewer.drawArea(scan, [200, 600], [400, 450], 'Green');
  const { bytes } = await viewer.exportAs('Annotated PDF');
  const [before] = await readWithPdfium(readFileSync(fixturePath('image-only.pdf')));
  const [after] = await readWithPdfium(bytes);
  expect([after?.width, after?.height, after?.text]).toEqual([before?.width, before?.height, before?.text]);
  expectAreaBetween(onRenderedPage(scan, before!), onRenderedPage(scan, after!), [200, 600], [400, 450]);
});
