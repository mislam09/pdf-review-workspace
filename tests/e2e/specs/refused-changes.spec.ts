import { expect, test, type Page } from '@playwright/test';
import { Person } from '../support/people';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { sql } from '../support/stack';
import { countRows, outbox, serverReview } from '../support/storage';
import { openPdf } from '../support/viewer';

/** Moves the note that waits in the browser to a place that no page has, as damaged data could. */
const moveWaitingNoteOffThePage = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open('pdf-review-workspace');
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const transaction = opening.result.transaction('outbox', 'readwrite');
          const store = transaction.objectStore('outbox');
          store.openCursor().onsuccess = ({ target }) => {
            const cursor = (target as IDBRequest<IDBCursorWithValue | null>).result;
            if (!cursor) return;
            cursor.value.payload.geometry = { point: [9_999, 9_999] };
            cursor.update(cursor.value);
          };
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            opening.result.close();
            resolve();
          };
        };
      }),
  );

test('E11 what was written before access was removed or reduced stays, with the reason and a way out', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  await sam.context.setOffline(true);
  await sam.viewer.expectState('offline');
  const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'Written in good faith');

  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  await alex.page.getByRole('button', { name: 'Remove access for Sam' }).click();
  await alex.page.getByRole('dialog').getByRole('button', { name: 'Remove access', exact: true }).click();
  await expect(alex.page.getByRole('button', { name: 'Remove access for Sam' })).toHaveCount(0);
  await alex.page.keyboard.press('Escape');
  const link = await alex.invite('Viewer');

  await sam.context.setOffline(false);
  await sam.viewer.expectState('attention');
  await expect(sam.page.getByText('The server no longer offers this document to your account.')).toBeVisible();
  await expect(sam.viewer.thread(mark)).toContainText('Written in good faith');
  expect(await outbox(sam.page)).toHaveLength(1);

  // Invited again, but only to read. The note still cannot be sent, and still is not lost.
  await sam.page.goto(link);
  await sam.page.getByRole('button', { name: 'Accept invitation' }).click();
  await sam.viewer.ready(1);
  await sam.viewer.expectState('attention');
  await sam.viewer.status.getByRole('button').click();
  await expect(sam.page.getByText(/You can now only read this document, so 1 change .* cannot be sent/).first()).toBeVisible();
  await sam.page.keyboard.press('Escape');
  await expect(sam.viewer.thread(mark)).toContainText('Written in good faith');
  expect((await serverReview(documentId)).marks).toEqual([]);
  const { bytes } = await sam.viewer.exportAs('Review bundle (ZIP)');
  expect(bytes.length).toBeGreaterThan(0);
});

test('E12 a change with impossible geometry is refused, explained and changes nothing else', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const good = await sam.viewer.addNote(firstPage(), [450, 300], 'In its place');
  await sam.viewer.expectState('current');
  await sam.context.setOffline(true);
  await sam.viewer.expectState('offline');
  await sam.viewer.addNote(firstPage(), [300, 420], 'Where is this?');
  await moveWaitingNoteOffThePage(sam.page);
  await sam.context.setOffline(false);

  await sam.viewer.expectState('attention');
  await expect(sam.viewer.attention).toContainText('Where is this?');
  expect((await serverReview(documentId)).marks.map(({ id }) => id)).toEqual([good]);
  await sam.viewer.attention.getByRole('button', { name: 'Discard my change' }).click();
  await expectConverged(documentId, [alex, sam]);
  expect((await serverReview(documentId)).marks.map(({ body }) => body)).toEqual(['In its place']);
});

test('E12 an upload over the quota of the account is refused and leaves the local document as it was', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex');
  await alex.register();
  await openPdf(alex.page, SHARED_FILE);
  const first = await alex.publish();
  // Together with this one, the account owns as many documents as the server allows. These have no files.
  await sql(`insert into documents select (jsonb_populate_record(d, jsonb_build_object(
    'id', gen_random_uuid(), 'publish_key', gen_random_uuid()))).* from documents d, generate_series(1, 19) where d.id = '${first}'`);
  const ofAlex = `owner_id = (select owner_id from documents where id = '${first}')`;
  const owned = () => countRows('documents', ofAlex);
  expect(await owned()).toBe(20);

  await alex.page.getByRole('link', { name: 'Library' }).click();
  await openPdf(alex.page, 'image-only.pdf');
  const mark = await alex.viewer.addNote(firstPage(), [300, 420], 'Stays on this device');
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  await alex.page.getByRole('dialog', { name: 'Share document' }).getByRole('button', { name: 'Upload and share' }).click();
  await expect(alex.page.getByText('You already own 20 shared documents').first()).toBeVisible();
  await alex.page.keyboard.press('Escape');
  await alex.page.getByRole('button', { name: 'Cancel upload' }).first().click();
  await alex.viewer.expectState('local');
  await alex.viewer.comment(mark, 'Still editable');
  expect(await owned()).toBe(20);
  // A document without its file would make a backup of this server fail.
  await sql(`delete from documents where ${ofAlex} and id <> '${first}'`);
});
