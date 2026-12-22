import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { inspectPdf, openPdf } from '../../src/pdf/engine';
import { PdfTextSearch } from '../../src/pdf/search';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

it('ships a quickstart guide that the app itself accepts and can search', async () => {
  const bytes = new Uint8Array(readFileSync(join(import.meta.dirname, '../../public/quickstart.pdf')));
  expect(await inspectPdf(bytes)).toEqual({ ok: true, pageCount: 3, title: 'PDF Review Workspace: quickstart' });
  const pdf = await openPdf(bytes);
  const { matches } = await new PdfTextSearch(pdf).search('try it here');
  expect(matches.map(({ pageIndex }) => pageIndex)).toEqual([0, 1, 2]);
  await pdf.destroy();
});
