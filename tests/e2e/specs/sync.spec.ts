import { expect, test } from '@playwright/test';
import { FaultProxy } from '../support/fault-proxy';
import { textItem } from '../support/geometry';
import { Person, waitForServiceWorker } from '../support/people';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { clientReview, countRows, outbox, serverReview } from '../support/storage';
import { openPdf, Viewer } from '../support/viewer';

const operations = (request: { method?: string; url?: string }) =>
  request.method === 'POST' && /\/operations$/.test(request.url ?? '');

/** The same account at a second browser, with the shared document open. */
async function secondDevice(browser: Parameters<typeof Person.open>[0], person: Person, documentId: string): Promise<Person> {
  const other = await Person.open(browser, person.displayName, { username: person.username });
  await other.signIn();
  await other.page.goto(`/#/doc/${documentId}`);
  await other.viewer.ready(1);
  await other.viewer.expectState('current');
  return other;
}

test('E07 work done offline survives a reload and merges with what others did meanwhile', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  await waitForServiceWorker(sam.page);
  const shared = await sam.viewer.addNote(firstPage(), [300, 420], 'First thought');
  await expect(alex.viewer.thread(shared)).toBeVisible();

  await sam.context.setOffline(true);
  await sam.viewer.expectState('offline');
  const offline = await sam.viewer.highlight(firstPage(), textItem(firstPage(), 1), textItem(firstPage(), 2), 'Green');
  await sam.viewer.comment(offline, 'Written on the train');
  await sam.viewer.comment(shared, 'Second thought');
  await sam.page.reload();
  await sam.viewer.ready(1);
  await expect(sam.viewer.thread(offline)).toContainText('Written on the train');
  await sam.viewer.expectState('offline');
  expect((await outbox(sam.page)).map(({ state }) => state)).not.toContain('acked');

  const online = await alex.viewer.addNote(firstPage(), [450, 300], 'Meanwhile at the desk');
  await alex.viewer.expectState('current');
  expect((await serverReview(documentId)).marks.map(({ id }) => id).sort()).toEqual([shared, online].sort());

  await sam.context.setOffline(false);
  await expectConverged(documentId, [alex, sam]);
  const { marks } = await serverReview(documentId);
  expect(marks.map(({ body }) => body).sort()).toEqual(['Meanwhile at the desk', 'Second thought', 'Written on the train']);
  expect(await outbox(sam.page)).toEqual([]);
});

test('E08 competing edits are both kept until the author decides', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'Original wording');
  await sam.viewer.expectState('current');
  const laptop = await secondDevice(browser, sam, documentId);

  const compete = async (offlineText: string, onlineText: string) => {
    await laptop.context.setOffline(true);
    await laptop.viewer.expectState('offline');
    await laptop.viewer.comment(mark, offlineText);
    await sam.viewer.comment(mark, onlineText);
    await sam.viewer.expectState('current');
    await laptop.context.setOffline(false);
    await laptop.viewer.expectState('attention');
    await expect(laptop.viewer.attention).toContainText(offlineText);
    await expect(laptop.viewer.attention).toContainText(onlineText);
    // Nothing was overwritten on the server while the decision is open.
    expect((await serverReview(documentId)).marks[0]?.body).toBe(onlineText);
  };

  await compete('Laptop wording 1', 'Desktop wording 1');
  await laptop.page.reload();
  await laptop.viewer.ready(1);
  await expect(laptop.viewer.attention).toContainText('Laptop wording 1');
  await laptop.viewer.attention.getByRole('button', { name: 'Keep the server version' }).click();
  await expectConverged(documentId, [alex, sam, laptop]);
  expect((await serverReview(documentId)).marks[0]?.body).toBe('Desktop wording 1');

  await compete('Laptop wording 2', 'Desktop wording 2');
  await laptop.viewer.attention.getByRole('button', { name: 'Use my version' }).click();
  await expectConverged(documentId, [alex, sam, laptop]);
  expect((await serverReview(documentId)).marks[0]?.body).toBe('Laptop wording 2');
});

test('E08 a text that another tab changed is shown before it can be replaced', async ({ page, context }) => {
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  const mark = await viewer.addNote(firstPage(), [300, 420], 'First wording');
  const secondTab = await context.newPage();
  await secondTab.goto(page.url());
  const second = new Viewer(secondTab);
  await second.ready(1);

  const thread = await viewer.openThread(mark);
  await thread.getByRole('button', { name: 'Edit comment' }).click();
  const field = thread.getByLabel('Comment', { exact: true });
  await field.fill('Wording of the first tab');
  await second.comment(mark, 'Wording of the second tab');
  await expect(thread.getByText('This text was changed in another place while you were writing.')).toBeVisible();
  await expect(thread).toContainText('Wording of the second tab');
  await expect(field).toHaveValue('Wording of the first tab');

  await thread.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(second.thread(mark)).toContainText('Wording of the first tab');
  await expect(second.thread(mark)).not.toContainText('Wording of the second tab');
});

test('E08 an old edit never brings a deleted mark back', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'To be deleted');
  await sam.viewer.expectState('current');
  await expect(alex.viewer.thread(mark)).toBeVisible();

  await sam.context.setOffline(true);
  await sam.viewer.expectState('offline');
  await sam.viewer.comment(mark, 'Edited too late');
  await alex.viewer.deleteMark(mark);
  await alex.viewer.expectState('current');
  await sam.context.setOffline(false);
  await sam.viewer.expectState('attention');
  await expect(sam.viewer.attention).toContainText('Edited too late');
  expect((await serverReview(documentId)).marks).toEqual([]);
  expect(await countRows('annotations', `id = '${mark}' and deleted and body = ''`)).toBe(1);

  // Restoring is a decision and creates a new mark. The deleted one stays deleted.
  await sam.viewer.attention.getByRole('button', { name: 'Restore as a new mark' }).click();
  await expectConverged(documentId, [alex, sam]);
  const { marks } = await serverReview(documentId);
  expect(marks.map(({ body }) => body)).toEqual(['Edited too late']);
  expect(marks[0]?.id).not.toBe(mark);
  expect(await countRows('annotations', `id = '${mark}' and deleted`)).toBe(1);
});

test('E09 a mark whose confirmation was lost is stored exactly once', async ({ browser }) => {
  const proxy = await FaultProxy.start();
  try {
    const { alex, sam, documentId } = await shareDocument(browser, { samUrl: proxy.url });
    proxy.dropNextResponse(operations, { thenRefuse: true });
    const mark = await sam.viewer.addNote(firstPage(), [300, 420], 'Sent once, confirmed later');
    await expect.poll(() => proxy.exchanges.filter(({ dropped }) => dropped).length).toBe(1);
    // The server has committed the mark, but this browser cannot know that.
    expect(await countRows('annotations', `document_id = '${documentId}'`)).toBe(1);
    const [waiting] = await outbox(sam.page);
    expect(waiting).toBeDefined();

    proxy.allowAll();
    await sam.page.reload();
    await sam.viewer.ready(1);
    await expectConverged(documentId, [alex, sam]);
    expect(proxy.exchanges.filter(({ method, path }) => operations({ method, url: path })).length).toBeGreaterThanOrEqual(2);
    expect(await countRows('annotations', `document_id = '${documentId}'`)).toBe(1);
    expect(await countRows('changes', `document_id = '${documentId}'`)).toBe(1);
    expect(await countRows('operation_receipts', `document_id = '${documentId}' and op_id = '${waiting?.opId}'`)).toBe(1);
    expect((await serverReview(documentId)).marks[0]).toMatchObject({ id: mark, revision: 1 });
  } finally {
    await proxy.close();
  }
});

test('E09 a confirmation does not let a browser skip an earlier change by somebody else', async ({ browser }) => {
  const proxy = await FaultProxy.start();
  try {
    const { alex, sam, documentId } = await shareDocument(browser, { samUrl: proxy.url });
    // Sam can send, but receives neither changes nor notifications.
    proxy.refuse((request) => /\/changes\?|\/hubs\//.test(request.url ?? ''));
    const earlier = await alex.viewer.addNote(firstPage(), [450, 300], 'Came first');
    await alex.viewer.expectState('current');
    const later = await sam.viewer.addNote(firstPage(), [300, 420], 'Came second');
    await expect.poll(() => countRows('changes', `document_id = '${documentId}'`)).toBe(2);
    await expect.poll(async () => (await outbox(sam.page)).map(({ state }) => state)).toEqual(['acked']);
    const held = await clientReview(sam.page, documentId);
    expect(held.marks).toEqual([]);
    await expect(sam.viewer.thread(later)).toBeVisible();
    await expect(sam.viewer.status).not.toHaveAttribute('data-state', 'current');

    proxy.allowAll();
    await expectConverged(documentId, [alex, sam]);
    expect((await clientReview(sam.page, documentId)).marks.map(({ id }) => id).sort()).toEqual([earlier, later].sort());
  } finally {
    await proxy.close();
  }
});
