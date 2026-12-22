import { expect, test } from '@playwright/test';
import { FaultProxy } from '../support/fault-proxy';
import { Person } from '../support/people';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { countRows, outbox, serverReview } from '../support/storage';
import { openPdf } from '../support/viewer';

const ownedBy = (person: Person) => `owner_id = (select id from users where user_name = '${person.username}')`;

test('E11 an ended session keeps the draft and continues after signing in again', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  await sam.context.clearCookies();
  const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'Written after the session ended');
  await sam.viewer.expectState('signin');
  await expect(sam.viewer.status).toContainText('Sign in to synchronize');
  expect(await outbox(sam.page)).toHaveLength(1);
  expect((await serverReview(documentId)).marks).toEqual([]);

  await sam.page.reload();
  await sam.viewer.ready(1);
  await expect(sam.viewer.thread(mark)).toContainText('Written after the session ended');
  await sam.page.getByRole('button', { name: 'Sign in' }).first().click();
  await sam.signIn();
  await expectConverged(documentId, [alex, sam]);
  expect((await serverReview(documentId)).marks).toHaveLength(1);
});

test('E11 changes arrive by polling when live notifications are unavailable', async ({ browser }) => {
  const proxy = await FaultProxy.start();
  try {
    proxy.refuse((request) => (request.url ?? '').startsWith('/hubs/'));
    const { alex, sam, documentId } = await shareDocument(browser, { samUrl: proxy.url });
    const mark = await alex.viewer.addNote(firstPage(), [300, 420], 'No push for this one');
    await expect(sam.viewer.thread(mark)).toBeVisible({ timeout: 45_000 });
    await sam.viewer.reply(mark, 'Received by polling');
    await expectConverged(documentId, [alex, sam]);
  } finally {
    await proxy.close();
  }
});

test('E11 an interrupted upload can be continued and never creates two documents', async ({ browser }) => {
  const proxy = await FaultProxy.start();
  try {
    const alex = await Person.open(browser, 'Alex', { url: proxy.url });
    await alex.register();
    await openPdf(alex.page, SHARED_FILE);
    const localId = alex.viewer.documentId;
    const mark = await alex.viewer.addNote(firstPage(), [300, 420], 'Part of the first upload');
    const isUpload = (request: { method?: string; url?: string }) => request.method === 'POST' && request.url === '/api/documents';

    proxy.refuse(isUpload);
    await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = alex.page.getByRole('dialog', { name: 'Share document' });
    await dialog.getByRole('button', { name: 'Upload and share' }).click();
    await expect(alex.page.getByRole('button', { name: 'Continue' }).first()).toBeVisible();
    expect(await countRows('documents', ownedBy(alex))).toBe(0);
    await alex.page.reload();
    await expect(alex.viewer.thread(mark)).toContainText('Part of the first upload');

    // This time the server stores the file, but the answer gets lost.
    proxy.allowAll();
    proxy.dropNextResponse(isUpload);
    const again = alex.page.getByRole('button', { name: 'Continue' }).first();
    await expect(async () => {
      if (await again.isVisible()) await again.click();
      expect(alex.page.url()).not.toContain(localId);
    }).toPass({ timeout: 40_000 });
    await alex.viewer.ready();
    await alex.viewer.expectState('current');
    expect(proxy.exchanges.filter(({ dropped }) => dropped)).toHaveLength(1);
    expect(await countRows('documents', ownedBy(alex))).toBe(1);
    expect((await serverReview(alex.viewer.documentId)).marks.map(({ body }) => body)).toEqual(['Part of the first upload']);
  } finally {
    await proxy.close();
  }
});

test('E12 a canceled upload leaves the local document as it was and nothing on the server', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex');
  await alex.register();
  await openPdf(alex.page, SHARED_FILE);
  const localId = alex.viewer.documentId;
  const mark = await alex.viewer.addNote(firstPage(), [300, 420], 'Stays here');
  const devtools = await alex.context.newCDPSession(alex.page);
  await devtools.send('Network.enable');
  await devtools.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: 50_000, uploadThroughput: 600 });
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  await alex.page.getByRole('dialog').getByRole('button', { name: 'Upload and share' }).click();
  await alex.page.getByRole('button', { name: 'Cancel upload' }).first().click();
  await devtools.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  await expect(alex.page.getByRole('button', { name: 'Cancel upload' })).toHaveCount(0);
  await alex.viewer.expectState('local');
  expect(alex.viewer.documentId).toBe(localId);
  await alex.page.keyboard.press('Escape');
  await alex.viewer.comment(mark, 'Still editable');
  await expect.poll(() => countRows('documents', ownedBy(alex))).toBe(0);
});
