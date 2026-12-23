import { unzipSync } from 'fflate';
import { expect, test } from '@playwright/test';
import { fixturePage, textItem } from '../support/geometry';
import { fixtures, readWithPdfium, sha256 } from '../support/pdf';
import { waitForServiceWorker } from '../support/people';
import { openPdf } from '../support/viewer';

test('E03 after one online visit everything local works without a connection', async ({ page, context }) => {
  const sent: string[] = [];
  context.on('request', (request) => {
    if (request.method() !== 'GET') sent.push(`${request.method()} ${request.url()}`);
  });
  await page.goto('/');
  await waitForServiceWorker(page);
  await openPdf(page, 'text-mixed-sizes.pdf');
  await context.setOffline(true);
  const answered: string[] = [];
  page.on('response', (response) => {
    if (!response.fromServiceWorker() && response.url().startsWith('http')) answered.push(response.url());
  });

  await page.reload();
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('link', { name: 'text-mixed-sizes' })).toBeVisible();
  const viewer = await openPdf(page, 'rotated-cropped.pdf');
  const fixture = fixturePage(fixtures['rotated-cropped.pdf'], 0);
  const highlight = await viewer.highlight(fixture, textItem(fixture, 0), textItem(fixture, 1));
  const note = await viewer.addNote(fixture, [300, 300], 'Written without a connection.');

  await page.reload();
  await viewer.ready(1);
  await expect(viewer.thread(highlight)).toBeVisible();
  await expect(viewer.thread(note)).toContainText('Written without a connection.');

  const annotated = await viewer.exportAs('Annotated PDF');
  expect(annotated.name).toBe('rotated-cropped - reviewed.pdf');
  const pages = await readWithPdfium(annotated.bytes);
  expect(pages).toHaveLength(5);
  expect(pages[0]?.text).toContain('Rotation 0 heading');

  const bundle = await viewer.exportAs('Review bundle (ZIP)');
  expect(bundle.name).toBe('rotated-cropped - review.zip');
  const entries = unzipSync(bundle.bytes);
  expect(Object.keys(entries).sort()).toEqual(['comments.txt', 'rotated-cropped - reviewed.pdf']);
  expect(new TextDecoder().decode(entries['comments.txt'])).toContain('Written without a connection.');

  const original = await viewer.downloadOriginal();
  expect(sha256(original.bytes)).toBe(fixtures['rotated-cropped.pdf']?.sha256);
  await viewer.expectState('local');
  expect(answered).toEqual([]);
  expect(sent).toEqual([]);
});
