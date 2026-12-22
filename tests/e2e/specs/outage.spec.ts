import { expect, test } from '@playwright/test';
import { fixtures } from '../support/pdf';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { startApp, stopApp, storedFileHash } from '../support/stack';
import { outbox, serverReview } from '../support/storage';

test('E11 a server restart loses neither stored data, sessions nor drafts', async ({ browser }) => {
  test.setTimeout(120_000);
  const { alex, sam, documentId } = await shareDocument(browser);
  const before = await alex.viewer.addNote(firstPage(), [450, 300], 'Before the restart');
  await expectConverged(documentId, [alex, sam]);
  const stored = await serverReview(documentId);

  await stopApp();
  try {
    const during = await sam.viewer.addNote(firstPage(), [300, 420], 'While the server was away');
    await sam.viewer.expectState('offline');
    await sam.viewer.comment(during, 'While the server was away, edited');
    expect((await outbox(sam.page)).length).toBeGreaterThan(0);
  } finally {
    await startApp();
  }

  expect((await serverReview(documentId)).marks.find(({ id }) => id === before)).toEqual(stored.marks[0]);
  expect(await storedFileHash(documentId)).toBe(fixtures[SHARED_FILE]?.sha256);
  await sam.viewer.status.click();
  const retry = sam.page.getByRole('button', { name: 'Retry now' });
  if (await retry.isVisible()) await retry.click();
  // Nobody signs in again: the keys that protect the session cookies outlive the container.
  await expectConverged(documentId, [alex, sam]);
  expect((await serverReview(documentId)).marks.map(({ body }) => body).sort()).toEqual([
    'Before the restart',
    'While the server was away, edited',
  ]);
});
