import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { LOCAL_EDITION_BASE } from '../support/environment';
import { fixturePage, textItem } from '../support/geometry';
import { fixtures, readWithPdfium } from '../support/pdf';
import { waitForServiceWorker } from '../support/people';
import { serveLocalEdition } from '../support/static-server';
import { openPdf } from '../support/viewer';

let server: Server;
let requests: string[];
let url: string;

test.beforeAll(async () => {
  ({ server, requests } = await serveLocalEdition());
  url = `http://localhost:${(server.address() as AddressInfo).port}${LOCAL_EDITION_BASE}`;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test('E15 the static edition reviews and exports from a repository path, also offline', async ({ page, context }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  // Everything the browser asks for, offline or not, whoever would have to answer it.
  const elsewhere: string[] = [];
  context.on('request', (request) => {
    const isOwnFile = request.method() === 'GET' && (request.url().startsWith(url) || request.url().startsWith('blob:'));
    if (!isOwnFile) elsewhere.push(`${request.method()} ${request.url()}`);
  });
  await page.goto(url);
  await waitForServiceWorker(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  for (const name of [/sign in/i, /share/i, /account/i, /synchroni[sz]e/i]) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }
  await expect(page.getByRole('link', { name: 'host the application yourself' })).toHaveAttribute(
    'href',
    'https://github.com/mislam09/pdf-review-workspace/blob/main/docs/deployment.md',
  );

  // Link previews and the installation dialog must not promise what only the server edition can do.
  const description = 'Read, annotate and review PDF documents on this device.';
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', description);
  expect(await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    return link && ((await (await fetch(link.href)).json()) as { description: string }).description;
  })).toBe(description);

  const viewer = await openPdf(page, 'text-mixed-sizes.pdf');
  await expect(page.getByRole('button', { name: /share/i })).toHaveCount(0);
  const fixture = fixturePage(fixtures['text-mixed-sizes.pdf'], 0);
  const mark = await viewer.highlight(fixture, textItem(fixture, 1), textItem(fixture, 2));
  await viewer.comment(mark, 'Made in the static edition');

  await context.setOffline(true);
  await page.reload();
  await viewer.ready(1);
  await expect(viewer.thread(mark)).toContainText('Made in the static edition');
  const { bytes } = await viewer.exportAs('Annotated PDF');
  expect((await readWithPdfium(bytes))[0]?.text).toContain('Fixture page 1');
  await page.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('link', { name: 'text-mixed-sizes' })).toBeVisible();

  expect(requests.filter((request) => !request.startsWith(`GET ${LOCAL_EDITION_BASE}`))).toEqual([]);
  expect(elsewhere).toEqual([]);
  expect(problems).toEqual([]);
});
