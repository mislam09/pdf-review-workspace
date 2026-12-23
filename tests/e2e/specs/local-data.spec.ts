import { expect, test, type Page } from '@playwright/test';
import { Person, waitForServiceWorker } from '../support/people';
import { firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { countRows, outbox, readTable, serverReview } from '../support/storage';
import { openPdf } from '../support/viewer';

/** Address and content of everything the service worker has cached. */
const cachedUrls = (page: Page) =>
  page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
    }
    return urls;
  });

const openActions = (page: Page, title: string) => page.getByRole('button', { name: `Actions for ${title}` }).click();

test('E13 removing a local copy and deleting for everyone are different things', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'Stays on the server');
  await sam.viewer.expectState('current');
  await sam.page.getByRole('link', { name: 'Library' }).click();
  await openActions(sam.page, 'text-mixed-sizes');
  await expect(sam.page.getByRole('menuitem', { name: 'Delete for everyone' })).toHaveCount(0);
  await sam.page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await sam.page.getByRole('dialog').getByRole('button', { name: 'Remove from this device' }).click();
  await expect(sam.page.getByText('Not on this device')).toBeVisible();
  expect(await readTable(sam.page, 'files')).toEqual([]);
  expect((await serverReview(documentId)).marks).toHaveLength(1);
  await sam.page.getByRole('link', { name: 'text-mixed-sizes' }).click();
  await sam.viewer.ready(1);
  await expect(sam.viewer.thread(mark)).toBeVisible();

  await alex.page.getByRole('link', { name: 'Library' }).click();
  await openActions(alex.page, 'text-mixed-sizes');
  await alex.page.getByRole('menuitem', { name: 'Delete for everyone' }).click();
  await alex.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(await countRows('documents', `id = '${documentId}'`)).toBe(1);
  await openActions(alex.page, 'text-mixed-sizes');
  await alex.page.getByRole('menuitem', { name: 'Delete for everyone' }).click();
  await alex.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
  await expect.poll(() => countRows('documents', `id = '${documentId}'`)).toBe(0);
  await expect(sam.viewer.status).toHaveAttribute('data-state', 'attention');
  await expect(sam.viewer.thread(mark)).toBeVisible();
});

test('E13 pending changes are announced before they could be lost, and accounts never mix', async ({ browser }) => {
  const { sam, documentId } = await shareDocument(browser);
  await waitForServiceWorker(sam.page);
  await sam.page.getByRole('link', { name: 'Library' }).click();
  await openPdf(sam.page, 'image-only.pdf');
  await sam.page.goto(`/#/doc/${documentId}`);
  await sam.viewer.ready(1);
  await sam.context.setOffline(true);
  await sam.viewer.addNote(firstPage(), [300, 420], 'Not sent yet');
  expect(await outbox(sam.page)).toHaveLength(1);

  await sam.page.getByRole('link', { name: 'Library' }).click();
  await openActions(sam.page, 'text-mixed-sizes');
  await sam.page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await expect(sam.page.getByRole('dialog')).toContainText(/1 change/);
  await sam.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(await outbox(sam.page)).toHaveLength(1);

  // Signing out needs the server. While its answer is blocked, the change stays unsent.
  await sam.page.route('**/operations', (route) => route.abort());
  await sam.context.setOffline(false);
  await sam.page.getByRole('button', { name: 'Sam' }).click();
  await sam.page.getByRole('menuitem', { name: 'Sign out' }).click();
  const warning = sam.page.getByRole('dialog');
  await expect(warning).toContainText(/1 change/);
  await warning.getByRole('button', { name: 'Cancel' }).click();
  await expect(sam.page.getByRole('button', { name: 'Sam' })).toBeVisible();
  await sam.page.unroute('**/operations');
  await expect.poll(async () => (await serverReview(documentId)).marks.length, { timeout: 45_000 }).toBe(1);
  await expect.poll(async () => (await outbox(sam.page)).length).toBe(0);

  // With everything on the server there is no question. A document open in another tab is closed as well.
  const secondTab = await sam.context.newPage();
  await secondTab.goto(`/#/doc/${documentId}`);
  await expect(secondTab.getByText('Not sent yet')).toBeVisible();
  await sam.page.getByRole('button', { name: 'Sam' }).click();
  await sam.page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(sam.page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
  await expect(sam.page.getByRole('dialog')).toHaveCount(0);
  await expect(secondTab.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
  await expect(secondTab.getByTestId('pdf-page')).toHaveCount(0);
  await expect(secondTab.getByText('Not sent yet')).toHaveCount(0);
  const profiles = (rows: { profileId: string }[]) => rows.map(({ profileId }) => profileId);
  for (const table of ['documents', 'files', 'annotations', 'replies', 'outbox']) {
    expect(new Set(profiles(await readTable(sam.page, table))).size, table).toBeLessThanOrEqual(1);
    expect(profiles(await readTable(sam.page, table)).filter((profile) => profile !== 'local')).toEqual([]);
  }

  // The next person at this browser sees the local file, but nothing of Sam's account.
  await sam.page.getByRole('button', { name: 'Sign in' }).first().click();
  await sam.page.getByRole('dialog').getByRole('button', { name: 'Create account' }).click();
  const dialog = sam.page.getByRole('dialog', { name: 'Create account' });
  await dialog.getByLabel('Username').fill(`${sam.username}-2`);
  await dialog.getByLabel('Display name').fill('Somebody else');
  await dialog.getByLabel('Password').fill('another long passphrase');
  await dialog.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(sam.page.getByRole('button', { name: 'Somebody else' })).toBeVisible();
  await expect(sam.page.getByRole('link', { name: 'image-only' })).toBeVisible();
  await expect(sam.page.getByRole('link', { name: 'text-mixed-sizes' })).toHaveCount(0);
  await sam.page.goto(`/#/doc/${documentId}`);
  await expect(sam.page.getByText('Not sent yet')).toHaveCount(0);

  const cached = await cachedUrls(sam.page);
  expect(cached.length).toBeGreaterThan(20);
  expect(cached.filter((path) => /^\/(api|hubs|health)\//.test(path))).toEqual([]);
});

test('E13 a local document is deleted with its file and marks, but only after a yes', async ({ page }) => {
  await page.goto('/');
  const kept = await openPdf(page, 'image-only.pdf');
  await kept.addNote(firstPage(), [300, 420], 'Belongs to the other document');
  await page.getByRole('link', { name: 'Library' }).click();
  const viewer = await openPdf(page, SHARED_FILE);
  const mark = await viewer.addNote(firstPage(), [300, 420], 'Only on this device');
  await viewer.reply(mark, 'With a reply');
  await page.getByRole('link', { name: 'Library' }).click();
  const rows = async () =>
    Promise.all(['documents', 'files', 'annotations', 'replies'].map(async (table) => (await readTable(page, table)).length));
  expect(await rows()).toEqual([2, 2, 2, 1]);

  const question = page.getByRole('dialog');
  await openActions(page, 'text-mixed-sizes');
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await question.getByRole('button', { name: 'Cancel' }).click();
  expect(await rows()).toEqual([2, 2, 2, 1]);
  await openActions(page, 'text-mixed-sizes');
  await page.getByRole('menuitem', { name: 'Remove from this device' }).click();
  await question.getByRole('button', { name: 'Remove from this device' }).click();
  await expect(page.getByRole('link', { name: 'text-mixed-sizes' })).toHaveCount(0);
  expect(await rows()).toEqual([1, 1, 1, 0]);
});

test('E13 a signed-in person’s local documents are not uploaded without being asked', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex');
  await alex.register();
  const sent: string[] = [];
  alex.page.on('request', (request) => {
    if (request.method() !== 'GET' && !request.url().includes('/hubs/')) sent.push(new URL(request.url()).pathname);
  });
  await openPdf(alex.page, SHARED_FILE);
  await alex.viewer.addNote(firstPage(), [300, 420], 'Private');
  await alex.page.reload();
  await alex.viewer.ready(1);
  await alex.viewer.expectState('local');
  await alex.page.getByRole('link', { name: 'Library' }).click();
  await expect(alex.page.getByRole('list', { name: 'On this device' }).getByRole('listitem')).toHaveCount(1);
  expect(sent).toEqual([]);
});
