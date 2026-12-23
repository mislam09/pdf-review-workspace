import { expect, test } from '@playwright/test';
import { expectYellowOver, onScreen, TOLERANCE } from '../support/alignment';
import { fixturePage, onText, textItem, toDisplayed } from '../support/geometry';
import { fixtures, sha256 } from '../support/pdf';
import { clientReview } from '../support/storage';
import { openPdf, Viewer } from '../support/viewer';

test('E01 a guest opens, searches and downloads a PDF without an account or an upload', async ({ page }) => {
  const written: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') written.push(`${request.method()} ${request.url()}`);
  });
  await page.goto('/');
  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  await expect(page.getByText('of 5', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'text-mixed-sizes' })).toBeVisible();
  await viewer.expectState('local');

  await viewer.search('unique marker');
  await expect(page.getByText('1 of 5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next match' }).click();
  await expect(page.getByText('2 of 5', { exact: true })).toBeVisible();
  await viewer.ready(2);
  await viewer.search('charlie');
  await expect(page.getByText('1 of 1', { exact: true })).toBeVisible();
  await viewer.ready(3);
  await viewer.search('zebra');
  await expect(page.getByText('No results')).toBeVisible();

  const original = await viewer.downloadOriginal();
  expect(original.name).toBe('text-mixed-sizes.pdf');
  expect(sha256(original.bytes)).toBe(fixtures['text-mixed-sizes.pdf']?.sha256);
  expect(written).toEqual([]);
});

test('E02 marks stay on their content through zoom, fit, page changes and reload', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'rotated-cropped.pdf');
  const document = fixtures['rotated-cropped.pdf'];
  const marked: { id: string; pageIndex: number }[] = [];

  for (const pageIndex of [0, 1, 2, 3, 4]) {
    await viewer.goToPage(pageIndex + 1);
    const fixture = fixturePage(document, pageIndex);
    const last = fixture.rotate === 0 && pageIndex === 4 ? textItem(fixture, 0) : textItem(fixture, 2);
    const id = await viewer.highlight(fixture, textItem(fixture, 0), last);
    marked.push({ id, pageIndex });
  }

  const checkPosition = async ({ id, pageIndex }: { id: string; pageIndex: number }) => {
    const fixture = fixturePage(document, pageIndex);
    const lines = pageIndex === 4 ? fixture.items.slice(0, 1) : fixture.items;
    const box = await viewer.tintBox(id);
    // The start of the first line and the far end of the longest line, on the displayed page.
    const longest = lines.reduce((a, b) => (a.width > b.width ? a : b));
    const [left] = toDisplayed(fixture, onText(textItem(fixture, 0), 0));
    const [right] = toDisplayed(fixture, onText(longest, 1));
    const isTurned = fixture.rotate === 90 || fixture.rotate === 270;
    const [x0, y0, x1, y1] = fixture.cropBox;
    const tolerance = TOLERANCE / (isTurned ? y1 - y0 : x1 - x0);
    expect(Math.abs(box.left - left), `left edge on page ${pageIndex + 1}`).toBeLessThan(tolerance);
    expect(Math.abs(box.right - right), `right edge on page ${pageIndex + 1}`).toBeLessThan(tolerance);
    for (const line of lines) {
      const [, middle] = toDisplayed(fixture, onText(line, 0.5));
      expect(middle).toBeGreaterThan(box.top);
      expect(middle).toBeLessThan(box.bottom);
    }
  };

  const stored = await clientReview(page, viewer.documentId);
  expect(stored.marks.map((mark) => mark.geometry.quads?.length).sort()).toEqual([1, 3, 3, 3, 3]);
  for (const mark of marked) {
    await viewer.goToPage(mark.pageIndex + 1);
    await page.getByRole('button', { name: 'Fit page' }).click();
    await viewer.ready();
    await checkPosition(mark);
    const fixture = fixturePage(document, mark.pageIndex);
    expectYellowOver(await onScreen(viewer, fixture), mark.pageIndex === 4 ? fixture.items.slice(0, 1) : fixture.items);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await viewer.ready();
    await checkPosition(mark);
    await page.getByRole('button', { name: 'Fit width' }).click();
    await viewer.ready();
    await checkPosition(mark);
  }

  await page.reload();
  await viewer.ready();
  expect(await clientReview(page, viewer.documentId)).toEqual(stored);
  for (const mark of marked) {
    await viewer.goToPage(mark.pageIndex + 1);
    await checkPosition(mark);
  }
});

test('E02 a scanned page takes area marks and notes, and mixed page sizes keep theirs', async ({ page }) => {
  await page.goto('/');
  let viewer = await openPdf(page, 'image-only.pdf');
  const scan = fixturePage(fixtures['image-only.pdf'], 0);
  await viewer.search('anything');
  await expect(page.getByText(/no (searchable )?text/i)).toBeVisible();
  const area = await viewer.drawArea(scan, [82, 670], [278, 554], 'Pink');
  const note = await viewer.addNote(scan, [400, 300], 'The table below this block is cut off.', 'Blue');
  const { marks } = await clientReview(page, viewer.documentId);
  const quad = marks.find((mark) => mark.id === area)?.geometry.quad ?? [];
  [82, 670, 278, 670, 278, 554, 82, 554].forEach((value, index) => expect(Math.abs((quad[index] ?? 0) - value)).toBeLessThan(1.5));
  const point = marks.find((mark) => mark.id === note)?.geometry.point ?? [];
  expect(Math.abs((point[0] ?? 0) - 400)).toBeLessThan(1.5);
  expect(Math.abs((point[1] ?? 0) - 300)).toBeLessThan(1.5);

  /** Where both marks are drawn, in points from the top left corner of the page. */
  const expectInPlace = async (when: string) => {
    await viewer.ready();
    const { left, top, right, bottom } = await viewer.tintBox(area);
    const drawn = [left * 612, top * 792, right * 612, bottom * 792];
    [82, 792 - 670, 278, 792 - 554].forEach((edge, index) =>
      expect(Math.abs((drawn[index] ?? 0) - edge), `edge ${index} of the area ${when}`).toBeLessThan(TOLERANCE));
    const [pin, paper] = [await viewer.mark(note).boundingBox(), await viewer.paper.boundingBox()];
    if (!pin || !paper) throw new Error('The note is not shown.');
    const center = [(pin.x + pin.width / 2 - paper.x) / paper.width * 612, (pin.y + pin.height / 2 - paper.y) / paper.height * 792];
    [400, 792 - 300].forEach((place, index) =>
      expect(Math.abs((center[index] ?? 0) - place), `center of the note ${when}`).toBeLessThan(TOLERANCE));
  };
  await expectInPlace('at first');
  for (const button of ['Fit page', 'Zoom in', 'Zoom in', 'Fit width']) {
    await page.getByRole('button', { name: button }).click();
    await expectInPlace(`after "${button}"`);
  }
  await page.reload();
  await expectInPlace('after opening the document again');

  await page.getByRole('link', { name: 'Library' }).click();
  viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  for (const pageIndex of [0, 2, 3]) {
    await viewer.goToPage(pageIndex + 1);
    const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], pageIndex);
    const id = await viewer.highlight(fixture, textItem(fixture, 1), textItem(fixture, 4));
    await page.getByRole('button', { name: 'Fit page' }).click();
    await viewer.ready();
    // Clicking the page would open the mark, so the pointer moves away before the picture is taken.
    await expect(viewer.mark(id)).toBeVisible();
    expectYellowOver(await onScreen(viewer, fixture), fixture.items.slice(1, 5));
  }
  await page.reload();
  for (const pageIndex of [0, 2, 3]) {
    await viewer.goToPage(pageIndex + 1);
    await page.getByRole('button', { name: 'Fit width' }).click();
    await page.getByRole('button', { name: 'Fit page' }).click();
    await viewer.ready();
    const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], pageIndex);
    expectYellowOver(await onScreen(viewer, fixture), fixture.items.slice(1, 5));
  }
  await expect(page.getByRole('article')).toHaveCount(3);
});

test('E02 text is selected from where the pointer was pressed, even after a pause or on selected text', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], 0);
  const [first, last] = [textItem(fixture, 1), textItem(fixture, 3)];
  // The second point is in the gap below the first line, beside the text.
  const id = await viewer.highlightAfterPause(fixture, [onText(first, 0.004), onText(first, 0.3, -0.55), onText(last, 0.999)]);
  await expect(viewer.thread(id)).toContainText(/A review mark is stored .* Each mark keeps the corners of/);
  await viewer.deleteMark(id);

  const { x, y } = await viewer.locate(fixture, onText(first, 0.5));
  await page.mouse.click(x, y, { clickCount: 3 });
  const selection = () => page.evaluate(() => String(getSelection()).replaceAll(/\s+/g, ' ').trim());
  expect(await selection()).toMatch(/^A review mark is stored .* refers to\.$/);
  await viewer.dragAfterPause(fixture, [onText(first, 0.5), onText(last, 0.999)]);
  expect(await selection()).toMatch(/^(?!A review).* refers to\. The original file .* corners of$/);
});

test('E02 a highlight that is begun at the very edge of a line contains that line', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], 0);
  // Chrome loses the start of a selection most reliably when it ends on the next line.
  const [first, last] = [textItem(fixture, 1), textItem(fixture, 2)];
  const quotes = async () => (await clientReview(page, viewer.documentId)).marks.map(({ quote }) => quote ?? '');
  await viewer.chooseTool('Highlight text');
  for (const [index, pixels] of [0.3, 0.6, 0.9].entries()) {
    const from = await viewer.locate(fixture, onText(first, 0));
    const to = await viewer.locate(fixture, onText(last, 0.5));
    await page.mouse.move(from.x - pixels, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await quotes()).length).toBe(index + 1);
  }
  for (const quote of await quotes()) expect(quote.startsWith(first.text.trim()), quote).toBe(true);
});

test('E02 right-to-left text is marked, quoted and found in the order in which it is read', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'right-to-left.pdf');
  const fixture = fixturePage(fixtures['right-to-left.pdf'], 0);
  const line = fixture.items.filter(({ y }) => y === textItem(fixture, 0).y).toSorted((a, b) => a.x - b.x);
  // From one end of the line to the other, over every word of it.
  const id = await viewer.highlight(fixture, line[0]!, line.at(-1)!);
  const { marks } = await clientReview(page, viewer.documentId);
  expect(marks.map(({ quote }) => quote)).toEqual(['המסמך נבדק בשנת 2026 עם PDF viewer חדש']);
  const box = await viewer.tintBox(id);
  const [left] = toDisplayed(fixture, onText(line[0]!, 0));
  const [right] = toDisplayed(fixture, onText(line.at(-1)!, 1));
  expect(Math.abs(box.left - left)).toBeLessThan(TOLERANCE / 400);
  expect(Math.abs(box.right - right)).toBeLessThan(TOLERANCE / 400);

  // This phrase starts at the end of the first line and ends in the second.
  await viewer.search('viewer חדש שורה שנייה');
  await expect(page.getByText('1 of 1', { exact: true })).toBeVisible();
});

test('E02 threads can be edited, resolved, filtered and deleted', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], 0);
  const first = await viewer.highlight(fixture, textItem(fixture, 1), textItem(fixture, 2));
  const second = await viewer.addNote(fixture, [420, 500], 'Check this margin.');
  await viewer.comment(first, 'Is this <b>always</b> true?');
  await viewer.reply(first, 'Yes, see the next line.');
  await expect(viewer.thread(first).locator('b')).toHaveCount(0);

  await (await viewer.openThread(second)).getByRole('button', { name: 'Resolve' }).click();
  await expect(viewer.thread(second).getByRole('button', { name: 'Reopen' })).toBeVisible();
  await viewer.comments.getByRole('radio', { name: /^Unresolved/ }).check({ force: true });
  await expect(viewer.thread(second)).toHaveCount(0);
  await expect(viewer.thread(first)).toBeVisible();
  await viewer.comments.getByRole('radio', { name: /^All/ }).check({ force: true });

  await viewer.mark(second).press('Enter');
  await expect(viewer.mark(second)).toHaveAttribute('aria-pressed', 'true');
  await viewer.deleteMark(first, { asks: /also deletes 1 reply/ });
  await expect(viewer.mark(first)).toHaveCount(0);
  await page.reload();
  await viewer.ready();
  await expect(viewer.thread(second)).toBeVisible();
  await expect(viewer.thread(first)).toHaveCount(0);
});

test('E02 files with active content never run it', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).port === '9') outside.push(request.url());
  });
  page.on('dialog', () => outside.push('dialog'));
  await page.goto('/');
  const viewer = await openPdf(page, 'active-content.pdf');
  await viewer.locate({ rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [] }, [180, 650]).then(({ x, y }) => page.mouse.click(x, y));
  await expect(new Viewer(page).paper).toBeVisible();
  expect(outside).toEqual([]);
});
