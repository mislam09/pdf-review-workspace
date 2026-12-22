import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fixturePath } from '../support/pdf';
import { readTable } from '../support/storage';
import { openPdf } from '../support/viewer';

const MEBIBYTE = 1024 * 1024;

test('E12 an empty library explains how to start and offers the quickstart guide', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the quickstart guide' }).click();
  await expect(page.getByTestId('pdf-page')).toHaveAttribute('data-render-state', 'ready');
  await expect(page.getByText('of 3', { exact: true })).toBeVisible();
});

test('E12 files that cannot be used are refused one by one and nothing is stored', async ({ page }) => {
  await page.goto('/');
  const cases: [name: string, message: RegExp][] = [
    ['encrypted-user-password.pdf', /password/i],
    ['encrypted-owner-only.pdf', /password|permission/i],
    ['corrupt.pdf', /not a readable PDF/i],
    ['not-a-pdf.pdf', /not a readable PDF/i],
    ['empty.pdf', /not a readable PDF|empty/i],
    ['pages-251.pdf', /more than 250 pages/i],
  ];
  for (const [name, message] of cases) {
    await page.getByTestId('file-input').setInputFiles(fixturePath(name));
    const alert = page.getByRole('alert').filter({ hasText: name });
    await expect(alert).toContainText(message);
  }
  // One byte over the limit. A valid file of the same kind is accepted at exactly 25 MiB below.
  const valid = readFileSync(fixturePath('text-mixed-sizes.pdf'));
  const padded = (size: number) => Buffer.concat([valid, Buffer.alloc(size - valid.length, '\n')]);
  await page.getByTestId('file-input').setInputFiles({ name: 'large.pdf', mimeType: 'application/pdf', buffer: padded(25 * MEBIBYTE + 1) });
  await expect(page.getByRole('alert').filter({ hasText: 'large.pdf' })).toContainText(/25 M/);
  for (const table of ['documents', 'files', 'annotations']) expect(await readTable(page, table)).toEqual([]);

  await openPdf(page, { name: 'exactly.pdf', buffer: padded(25 * MEBIBYTE) });
  await page.getByRole('link', { name: 'Library' }).click();
  const viewer = await openPdf(page, 'pages-250.pdf');
  await viewer.goToPage(250);
  expect(await readTable(page, 'documents')).toHaveLength(2);
});

test('E12 a full disk quota refuses the import and keeps what is there', async ({ page, context, baseURL }) => {
  await page.goto('/');
  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  await viewer.addNote({ rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [] }, [300, 420], 'Kept');
  await page.getByRole('link', { name: 'Library' }).click();
  const before = await readTable(page, 'annotations');

  const devtools = await context.newCDPSession(page);
  await devtools.send('Storage.overrideQuotaForOrigin', { origin: new URL(baseURL ?? '').origin, quotaSize: 1024 });
  const large = Buffer.concat([readFileSync(fixturePath('text-mixed-sizes.pdf')), Buffer.alloc(8 * MEBIBYTE, '\n')]);
  await page.getByTestId('file-input').setInputFiles({ name: 'too much.pdf', mimeType: 'application/pdf', buffer: large });
  await expect(page.getByRole('alert').filter({ hasText: /storage space/i })).toBeVisible();
  expect(await readTable(page, 'documents')).toHaveLength(1);
  expect(await readTable(page, 'annotations')).toEqual(before);

  await devtools.send('Storage.overrideQuotaForOrigin', { origin: new URL(baseURL ?? '').origin });
  await page.getByRole('link', { name: 'text-mixed-sizes' }).click();
  await viewer.ready(1);
  await expect(page.getByRole('article')).toContainText('Kept');
});
