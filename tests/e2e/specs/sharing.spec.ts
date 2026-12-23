import { randomUUID } from 'node:crypto';
import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { expect, test } from '@playwright/test';
import { APP_URL } from '../support/environment';
import { textItem } from '../support/geometry';
import { fixtures, sha256 } from '../support/pdf';
import { Person } from '../support/people';
import { expectConverged, firstPage, SHARED_FILE, shareDocument } from '../support/scenario';
import { sql, storedFileHash } from '../support/stack';
import { countRows, readTable, serverReview } from '../support/storage';
import { openPdf } from '../support/viewer';

const note = (x: number, y: number, body: string) => ({
  pageIndex: 0, kind: 'note', geometry: { point: [x, y] }, color: 'green', body, quote: null,
});

test('E05 publishing keeps existing marks, an invited reviewer gets in and nobody else does', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex');
  await openPdf(alex.page, SHARED_FILE);
  const highlight = await alex.viewer.highlight(firstPage(), textItem(firstPage(), 1), textItem(firstPage(), 3));
  await alex.viewer.comment(highlight, 'Please confirm these three lines.');
  await alex.viewer.reply(highlight, 'Added before sharing.');
  const pin = await alex.viewer.addNote(firstPage(), [420, 500], 'Margin note');
  await (await alex.viewer.openThread(pin)).getByRole('button', { name: 'Resolve' }).click();

  // Sharing leads through creating an account, and the upload still needs its own decision.
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  const share = alex.page.getByRole('dialog', { name: 'Share document' });
  await expect(share.getByText(/upload/i).first()).toBeVisible();
  await share.getByRole('button', { name: 'Close', exact: true }).first().click();
  await alex.page.getByRole('link', { name: 'Library' }).click();
  await alex.register();
  await alex.page.getByRole('link', { name: 'text-mixed-sizes' }).click();
  await alex.viewer.ready();
  expect(await countRows('documents', `owner_id = (select id from users where user_name = '${alex.username}')`)).toBe(0);
  const documentId = await alex.publish();

  expect(await storedFileHash(documentId)).toBe(fixtures[SHARED_FILE]?.sha256);
  const published = await serverReview(documentId);
  expect(published.marks.map(({ body, resolved }) => ({ body, resolved }))).toEqual(
    expect.arrayContaining([
      { body: 'Please confirm these three lines.', resolved: false },
      { body: 'Margin note', resolved: true },
    ]),
  );
  expect(published.replies.map(({ body }) => body)).toEqual(['Added before sharing.']);

  const link = await alex.invite('Reviewer');
  const sam = await Person.open(browser, 'Sam');
  await sam.page.goto(link);
  await expect(sam.page.getByRole('heading', { name: 'Invitation' })).toBeVisible();
  await sam.page.getByRole('button', { name: 'Sign in' }).first().click();
  await sam.register();
  await sam.page.getByRole('button', { name: 'Accept invitation' }).click();
  await sam.viewer.ready(1);
  await sam.viewer.expectState('current');
  await expect(sam.viewer.thread(highlight)).toContainText('Please confirm these three lines.');
  await expect(sam.viewer.thread(highlight)).toContainText('Alex');
  expect(sha256((await sam.viewer.downloadOriginal()).bytes)).toBe(fixtures[SHARED_FILE]?.sha256);
  await expectConverged(documentId, [alex, sam]);

  const robin = await Person.open(browser, 'Robin');
  await robin.register();
  for (const path of ['', '/file', '/snapshot', '/changes?after=0', '/members', '/invitations']) {
    expect((await robin.api.send('GET', `documents/${documentId}${path}`)).status(), path).toBe(404);
  }
  await robin.page.goto(`/#/doc/${documentId}`);
  await expect(robin.page.getByText('Please confirm these three lines.')).toHaveCount(0);
  await expect(robin.page.getByTestId('pdf-page')).toHaveCount(0);
  for (const person of [alex, sam, robin]) expect(person.problems).toEqual([]);
});

test('E05 signing in at the address of a shared document opens it right there', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const mark = await alex.viewer.addNote(firstPage(), [300, 400], 'Read this before Friday');
  await expect(sam.viewer.thread(mark)).toBeVisible();
  await sam.page.getByRole('link', { name: 'Library' }).click();
  await sam.signOut();
  expect(await readTable(sam.page, 'documents')).toEqual([]);

  await sam.page.goto(`/#/doc/${documentId}`);
  await expect(sam.page.getByRole('heading', { name: 'This document is not on this device' })).toBeVisible();
  await sam.signIn();
  await sam.viewer.ready(1);
  expect(sam.viewer.documentId).toBe(documentId);
  await expect(sam.viewer.thread(mark)).toContainText('Read this before Friday');
  await sam.viewer.reply(mark, 'Done');
  await expectConverged(documentId, [alex, sam]);
  expect((await serverReview(documentId)).replies.map(({ body }) => body)).toEqual(['Done']);
  for (const person of [alex, sam]) expect(person.problems).toEqual([]);
});

test('E06 marks and replies made at the same time by two people all arrive exactly once', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const thread = await alex.viewer.addNote(firstPage(), [300, 400], 'Where should this go?');
  await expect(sam.viewer.thread(thread)).toBeVisible();

  let sentBytes = 0;
  const uploads: string[] = [];
  for (const person of [alex, sam]) {
    person.page.on('request', (request) => {
      if (request.method() === 'GET') return;
      sentBytes += request.postDataBuffer()?.length ?? 0;
      if (new URL(request.url()).pathname === '/api/documents') uploads.push(request.url());
    });
  }
  await Promise.all([
    (async () => {
      await alex.viewer.highlight(firstPage(), textItem(firstPage(), 1), textItem(firstPage(), 1));
      await alex.viewer.addNote(firstPage(), [450, 300], 'From Alex');
      await alex.viewer.reply(thread, 'Alex: into the appendix.');
    })(),
    (async () => {
      await sam.viewer.highlight(firstPage(), textItem(firstPage(), 3), textItem(firstPage(), 4), 'Green');
      await sam.viewer.addNote(firstPage(), [450, 200], 'From Sam');
      await sam.viewer.reply(thread, 'Sam: into the summary.');
    })(),
  ]);

  await expectConverged(documentId, [alex, sam]);
  const { marks, replies } = await serverReview(documentId);
  expect(marks).toHaveLength(5);
  expect(replies.map(({ body }) => body).sort()).toEqual(['Alex: into the appendix.', 'Sam: into the summary.']);
  expect(uploads).toEqual([]);
  expect(sentBytes).toBeLessThan(fixtures[SHARED_FILE]!.sizeBytes);
  const numbers = (person: Person) =>
    person.page.getByRole('article').evaluateAll((all) => all.map((a) => [a.getAttribute('data-thread-id'), a.getAttribute('data-number')]));
  expect(await numbers(sam)).toEqual(await numbers(alex));
});

/** Connects to the live notifications of a document with the session of this person. */
async function listen(person: Person, documentId: string) {
  const cookie = (await person.context.cookies()).map(({ name, value }) => `${name}=${value}`).join('; ');
  const hub = new HubConnectionBuilder()
    .withUrl(`${APP_URL}hubs/review`, { headers: { Cookie: cookie, Origin: new URL(APP_URL).origin } })
    .configureLogging(LogLevel.None)
    .build();
  const changes: unknown[] = [];
  hub.on('DocumentChanged', (message) => changes.push(message));
  hub.on('AccessChanged', () => undefined);
  await hub.start();
  return { hub, changes, isSubscribed: await hub.invoke<boolean>('Subscribe', documentId) };
}

test('E10 roles are enforced by the server, not only by the interface', async ({ browser }) => {
  const { alex, sam, documentId } = await shareDocument(browser);
  const viewerLink = await alex.invite('Viewer');
  const kim = await Person.open(browser, 'Kim');
  await kim.register();
  await kim.accept(viewerLink);
  const mark = await alex.viewer.addNote(firstPage(), [300, 400], 'Written by Alex');

  await expect(kim.viewer.thread(mark)).toBeVisible();
  await expect(kim.page.getByText(/only read|can read/i).first()).toBeVisible();
  await expect(kim.viewer.thread(mark).getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
  const refused = await kim.api.operation(documentId, 'annotation.create', randomUUID(), 0, note(100, 100, 'x'));
  expect([refused.status, refused.body.code]).toEqual([403, 'read_only_role']);

  await expect(sam.viewer.thread(mark)).toBeVisible();
  await sam.viewer.openThread(mark);
  await expect(sam.viewer.thread(mark).getByRole('button', { name: 'Edit comment' })).toHaveCount(0);
  const { marks } = await serverReview(documentId);
  const revision = marks.find(({ id }) => id === mark)?.revision ?? 0;
  const edit = await sam.api.operation(documentId, 'annotation.update', mark, revision, { color: 'blue', body: 'Changed by Sam' });
  expect(edit.body.results?.[0]).toMatchObject({ status: 'rejected', code: 'not_permitted' });
  expect((await sam.api.send('POST', `documents/${documentId}/invitations`, { role: 'reviewer' })).status()).toBe(403);
  const [kimId] = (await sql(`select id from users where user_name = '${kim.username}'`))[0] ?? [];
  expect((await sam.api.send('DELETE', `documents/${documentId}/members/${kimId}`)).status()).toBe(403);
  expect((await sam.api.send('DELETE', `documents/${documentId}`)).status()).toBe(403);
  expect((await sam.api.send('PATCH', `documents/${documentId}`, { title: 'Renamed' })).status()).toBe(403);
  // Geometry outside the page and requests without an antiforgery token are refused as well.
  const outside = await sam.api.operation(documentId, 'annotation.create', randomUUID(), 0, note(9_999, 100, 'x'));
  expect(outside.body.results?.[0]).toMatchObject({ status: 'rejected', code: 'invalid_payload' });
  expect((await sam.context.request.post(`/api/documents/${documentId}/operations`, { data: { operations: [] } })).status()).toBe(400);
  expect((await serverReview(documentId)).marks).toHaveLength(1);

  const robin = await Person.open(browser, 'Robin');
  await robin.register();
  const outsider = await listen(robin, documentId);
  expect(outsider.isSubscribed).toBe(false);
  const [owner, reviewer] = [await listen(alex, documentId), await listen(sam, documentId)];
  expect([owner.isSubscribed, reviewer.isSubscribed]).toEqual([true, true]);
  await alex.viewer.addNote(firstPage(), [450, 200], 'Written before the removal');
  await expect.poll(() => Math.min(owner.changes.length, reviewer.changes.length)).toBeGreaterThan(0);
  const anonymous = await browser.newContext({ baseURL: APP_URL });
  expect((await anonymous.request.get(`/api/documents/${documentId}/file`)).status()).toBe(401);
  expect((await anonymous.request.post('/hubs/review/negotiate?negotiateVersion=1')).status()).toBe(401);

  // Removing access takes effect at once, also for a document that is open.
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  await alex.page.getByRole('button', { name: 'Remove access for Sam' }).click();
  await alex.page.getByRole('dialog').last().getByRole('button', { name: 'Remove access', exact: true }).click();
  await expect(sam.viewer.status).toHaveAttribute('data-state', 'attention');
  await expect(sam.page.getByText(/no longer have access/i).first()).toBeVisible();
  for (const path of ['/file', '/snapshot', '/changes?after=0']) {
    expect((await sam.api.send('GET', `documents/${documentId}${path}`)).status()).toBe(404);
  }
  expect((await sam.api.operation(documentId, 'annotation.create', randomUUID(), 0, note(100, 100, 'x'))).status).toBe(404);
  // A connection from before the removal hears nothing about later changes.
  const [ownerHeard, reviewerHeard] = [owner.changes.length, reviewer.changes.length];
  await alex.page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click();
  await alex.viewer.addNote(firstPage(), [450, 300], 'Written after the removal');
  await expect.poll(() => owner.changes.length).toBeGreaterThan(ownerHeard);
  // The answer to this comes after everything the server has sent to the connection before.
  expect(await reviewer.hub.invoke('Subscribe', documentId)).toBe(false);
  expect(reviewer.changes).toHaveLength(reviewerHeard);
  expect(outsider.changes).toEqual([]);
  for (const { hub } of [outsider, owner, reviewer]) await hub.stop();
  // The copy that was downloaded before stays readable, as the privacy notes say.
  await expect(sam.viewer.paper).toBeVisible();
});

test('E10 expired, revoked and used invitations are refused with their own explanation', async ({ browser }) => {
  const { alex, documentId } = await shareDocument(browser);
  const expired = await alex.invite('Reviewer');
  await sql(`update invitations set expires_at = now() - interval '1 minute' where document_id = '${documentId}' and accepted_at is null`);
  const revoked = await alex.invite('Reviewer');
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  const share = alex.page.getByRole('dialog', { name: 'Share document' });
  await share.getByRole('button', { name: 'Revoke' }).click();
  await expect(share.getByText(/^None\. An invitation leaves this list/)).toBeVisible();
  await alex.page.keyboard.press('Escape');
  const used = await alex.invite('Viewer');
  const kim = await Person.open(browser, 'Kim');
  await kim.register();
  await kim.accept(used);

  const robin = await Person.open(browser, 'Robin');
  await robin.register();
  for (const [link, message] of [[expired, /expired/i], [revoked, /revoked|withdrawn/i], [used, /already (been )?used/i]] as const) {
    await robin.page.goto('/');
    await robin.page.goto(link);
    await expect(robin.page.getByText(message).first()).toBeVisible();
    await expect(robin.page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
  }
  for (const [link, code] of [[expired, 'invitation_expired'], [revoked, 'invitation_revoked'], [used, 'invitation_used']] as const) {
    const answer = await robin.api.send('POST', 'invitations/accept', { token: new URL(link).hash.split('/').at(-1) });
    expect([answer.status(), ((await answer.json()) as { code: string }).code]).toEqual([410, code]);
  }
  await kim.page.goto('/');
  await kim.page.goto(used);
  await expect(kim.page.getByText(/already (have access|a member)/i).first()).toBeVisible();
  expect(await countRows('document_members', `document_id = '${documentId}'`)).toBe(3);
  const [token] = new URL(used).hash.split('/').slice(-1);
  expect(await countRows('invitations', `encode(token_hash, 'escape') like '%${token}%'`)).toBe(0);
});
