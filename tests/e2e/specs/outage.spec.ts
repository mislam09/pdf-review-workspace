import { expect, test } from '@playwright/test';
import { fixtures } from '../support/pdf';
import type { Person } from '../support/people';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { backUp, restore, startApp, stopApp, storedFileHash } from '../support/stack';
import { outbox, readTable, serverReview } from '../support/storage';

/**
 * Waiting for the next attempt could take up to half a minute. The application may also be back by
 * itself at any moment, and then the button is gone.
 */
async function retryNow({ page, viewer }: Person): Promise<void> {
  const isOffline = async () => (await viewer.status.getAttribute('data-state')) === 'offline';
  if (!(await isOffline())) return;
  await viewer.status.getByRole('button').click();
  await expect(async () => {
    if (await isOffline()) await page.getByRole('button', { name: 'Retry now' }).click({ timeout: 1_000 });
  }).toPass();
  await page.keyboard.press('Escape');
}

test('E11 a server restart loses neither stored data, sessions nor drafts', async ({ browser }) => {
  test.setTimeout(120_000);
  const { alex, sam, documentId } = await shareDocument(browser);
  const before = await alex.viewer.addNote(firstPage(), [450, 300], 'Before the restart');
  await expectConverged(documentId, [alex, sam]);
  const stored = await serverReview(documentId);

  await stopApp();
  try {
    // Nobody does anything at this browser, and still it does not go on claiming to be up to date.
    await alex.viewer.expectState('offline', 5_000);
    const during = await sam.viewer.addNote(firstPage(), [300, 420], 'While the server was away');
    await sam.viewer.expectState('offline');
    await sam.viewer.comment(during, 'While the server was away, edited');
    expect((await outbox(sam.page)).length).toBeGreaterThan(0);
  } finally {
    await startApp();
  }

  expect((await serverReview(documentId)).marks.find(({ id }) => id === before)).toEqual(stored.marks[0]);
  expect(await storedFileHash(documentId)).toBe(fixtures[SHARED_FILE]?.sha256);
  await retryNow(sam);
  // Nobody signs in again: the keys that protect the session cookies outlive the container.
  await expectConverged(documentId, [alex, sam]);
  expect((await serverReview(documentId)).marks.map(({ body }) => body).sort()).toEqual([
    'Before the restart',
    'While the server was away, edited',
  ]);
});

test('E11 a browser that was ahead of a restored backup takes over its state and keeps unsent work', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { alex, sam, documentId } = await shareDocument(browser);
  const kept = await alex.viewer.addNote(firstPage(), [450, 300], 'In the backup');
  await alex.viewer.reply(kept, 'Reply in the backup');
  const reworded = await sam.viewer.addNote(firstPage(), [300, 600], 'First wording');
  await expectConverged(documentId, [alex, sam]);
  const saved = await serverReview(documentId);
  const archive = await backUp(testInfo.outputPath('backup'));

  // Everybody goes on working, so both browsers know more than the backup does.
  await alex.viewer.comment(kept, 'Changed after the backup');
  await sam.viewer.comment(reworded, 'Second wording');
  const lost = await sam.viewer.addNote(firstPage(), [300, 420], 'Made after the backup');
  await retryNow(alex);
  await retryNow(sam);
  await expectConverged(documentId, [alex, sam]);
  await sam.context.setOffline(true);
  await sam.viewer.expectState('offline');
  await sam.viewer.comment(lost, 'Unsent wording for a mark the backup lacks');
  await sam.viewer.comment(reworded, 'Unsent third wording');
  await sam.viewer.reply(kept, 'Unsent reply');
  const unsent = await sam.viewer.addNote(firstPage(), [200, 200], 'Unsent note');

  await restore(archive);
  const restored = await serverReview(documentId);
  const withoutRevisions = ({ marks, replies }: typeof saved) => [...marks, ...replies].map((entry) => ({ ...entry, revision: 0 }));
  expect(withoutRevisions(restored)).toEqual(withoutRevisions(saved));
  // The same author has a second device, which goes on from what the backup contained.
  const { revision = 0 } = restored.marks.find(({ id }) => id === reworded) ?? {};
  const elsewhere = { color: 'yellow', body: 'Written after the restore' };
  const answer = await sam.api.operation(documentId, 'annotation.update', reworded, revision, elsewhere);
  expect(answer.body.results?.[0]).toMatchObject({ status: 'accepted' });

  // A browser without unsent work simply shows what the server has now, without a reload.
  await retryNow(alex);
  await expectConverged(documentId, [alex]);
  await expect(alex.viewer.thread(kept)).toContainText('In the backup');
  await expect(alex.viewer.thread(lost)).toHaveCount(0);

  // What was not sent yet arrives, or waits for a decision if the backup lacks what it belongs to.
  await sam.context.setOffline(false);
  await retryNow(sam);
  await expect(sam.viewer.attention).toContainText('Unsent wording for a mark the backup lacks');
  await expect(alex.viewer.thread(unsent)).toContainText('Unsent note');
  await expect(alex.viewer.thread(kept)).toContainText('Unsent reply');
  expect((await serverReview(documentId)).marks.map(({ id }) => id).sort()).toEqual([kept, reworded, unsent].sort());
  await sam.viewer.attention.getByRole('button', { name: 'Restore as a new mark' }).click();
  // The unsent wording was based on one that is lost, so it must not replace what is there now.
  await expect(sam.viewer.attention).toContainText('Unsent third wording');
  await expect(sam.viewer.attention).toContainText('Written after the restore');
  await sam.viewer.attention.getByRole('button', { name: 'Keep the server version' }).click();
  await expectConverged(documentId, [alex, sam]);

  // New work travels as before, and nobody had to sign in again.
  await alex.viewer.comment(kept, 'Changed after the restore');
  await expect(sam.viewer.thread(kept)).toContainText('Changed after the restore');
  await expectConverged(documentId, [alex, sam]);
  const { marks, replies } = await serverReview(documentId);
  expect(marks.map(({ body }) => body).sort()).toEqual([
    'Changed after the restore',
    'Unsent note',
    'Unsent wording for a mark the backup lacks',
    'Written after the restore',
  ]);
  expect(replies.map(({ body }) => body).sort()).toEqual(['Reply in the backup', 'Unsent reply']);
  expect(await readTable(sam.page, 'outbox')).toEqual([]);
});
