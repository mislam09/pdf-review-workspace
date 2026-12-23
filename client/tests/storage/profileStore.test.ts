import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberAccount, rememberedAccount } from '../../src/storage/accountMeta';
import type { ReviewDb } from '../../src/storage/db';
import { ProfileStore } from '../../src/storage/profileStore';
import type { AccountUser, DocumentRecord } from '../../src/storage/records';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { highlight, note, openTestDb, tickingEnvironment } from '../sync/support/fixtures';

const ALICE: AccountUser = { id: '0190c0de-0000-7000-8000-000000000001', username: 'alice', displayName: 'Alice' };
const BOB: AccountUser = { id: '0190c0de-0000-7000-8000-000000000002', username: 'bob', displayName: 'Bob' };

let db: ReviewDb;
let local: ProfileStore;
let commands: ReviewCommands;

beforeEach(async () => {
  db = await openTestDb();
  local = ProfileStore.local(db, tickingEnvironment());
  commands = new ReviewCommands(local);
});

const pdf = (content: string): Blob => new Blob([`%PDF-1.7 ${content}`]);
const importPdf = (content = 'a', originalName = 'report.pdf'): Promise<DocumentRecord> =>
  local.importDocument({ file: pdf(content), originalName, pageCount: 3 });

describe('importing', () => {
  it('stores the bytes unchanged together with their description', async () => {
    const document = await importPdf('content', 'C:\\Users\\me\\Übersicht.PDF');
    expect(document).toMatchObject({
      profileId: 'local', mode: 'local', title: 'Übersicht', originalName: 'Übersicht.PDF', pageCount: 3, role: 'owner',
      sha256: createHash('sha256').update('%PDF-1.7 content').digest('hex'),
    });
    expect(new TextDecoder().decode(await local.readFileBytes(document.id))).toBe('%PDF-1.7 content');
    expect(await local.getDocument(document.id)).toEqual(document);
  });

  it('keeps characters that force a writing direction out of names and titles', async () => {
    const { id, ...document } = await importPdf('content', '\u202e\u2066\u05d3\u05d5\u05d7\u200f report\u2069.pdf');
    expect(document).toMatchObject({ title: '\u05d3\u05d5\u05d7\u200f report', originalName: '\u05d3\u05d5\u05d7\u200f report.pdf' });
    await local.rename(id, '\u202dRenamed\u202c');
    expect(await local.getDocument(id)).toMatchObject({ title: 'Renamed' });
    await expect(local.rename(id, '\u202e ')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('keeps every import separate, whether the bytes or only the name are the same', async () => {
    const first = await importPdf('same', 'a.pdf');
    const second = await importPdf('same', 'a.pdf');
    const third = await importPdf('different', 'a.pdf');
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect(first.sha256).toBe(second.sha256);
    await commands.createMark(first.id, note('only in the first'));
    expect((await local.readReview(second.id))?.marks).toEqual([]);
  });

  it('leaves nothing behind when the browser runs out of space', async () => {
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === 'files') throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    });
    await expect(importPdf()).rejects.toMatchObject({ name: 'StorageError', code: 'quota' });
    expect([await db.documents.count(), await db.files.count()]).toEqual([0, 0]);

    vi.restoreAllMocks();
    await importPdf();
    expect(await local.listDocuments()).toHaveLength(1);
  });

  it('refuses files beyond the supported size and page count', async () => {
    const file = { size: 25 * 1024 * 1024 + 1 } as Blob;
    await expect(local.importDocument({ file, originalName: 'big.pdf', pageCount: 1 })).rejects.toMatchObject({ code: 'limit_reached' });
    await expect(local.importDocument({ file: pdf('x'), originalName: 'long.pdf', pageCount: 251 })).rejects.toMatchObject({ code: 'limit_reached' });
    await local.importDocument({ file: pdf('x'), originalName: 'limit.pdf', pageCount: 250 });
    expect(await db.documents.count()).toBe(1);
  });
});

describe('local review data', () => {
  it('changes marks directly and signs them with "You"', async () => {
    const { id } = await importPdf();
    const mark = await commands.createMark(id, highlight('check this', 'immutable original'));
    const reply = await commands.createReply(id, mark, 'answer');
    await commands.updateMark(id, mark, { body: 'checked' }, 1);
    await commands.setResolved(id, mark, true, 2);
    await commands.updateReply(id, reply, 'better answer', 1);

    const review = await local.readReview(id);
    expect(review?.marks).toMatchObject([
      {
        id: mark, number: 1, body: 'checked', quote: 'immutable original', color: 'green', resolved: true,
        authorName: 'You', isMine: true, pending: false, revision: 3,
        permissions: { edit: true, delete: true, resolve: true, reply: true },
        replies: [{ id: reply, body: 'better answer', authorName: 'You', revision: 2, pending: false }],
      },
    ]);
    expect(await db.annotations.toArray()).toMatchObject([{ authorId: null, revision: 3 }]);
    expect(await db.outbox.count()).toBe(0);
    expect(review?.document.modifiedAt).toBe(review?.marks[0]?.replies[0]?.updatedAt);
  });

  it('deletes a mark together with its replies', async () => {
    const { id } = await importPdf();
    const mark = await commands.createMark(id, note('thread'));
    await commands.createReply(id, mark, 'answer');
    await commands.deleteMark(id, mark, 1);
    expect([await db.annotations.count(), await db.replies.count()]).toEqual([0, 0]);
    await expect(commands.createReply(id, mark, 'too late')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('preserves text in any language exactly', async () => {
    const { id } = await importPdf();
    const body = '  مرحبا — проверить 🙂\r\n審閱 <b>&amp;</b>\t';
    await commands.createMark(id, note(body));
    expect((await local.readReview(id))?.marks[0]?.body).toBe(body);
  });

  it('removes only what no JSON document could carry', async () => {
    const { id } = await importPdf();
    await commands.createMark(id, highlight('ok', 'nul\0 and half an emoji \ud83d'));
    expect((await local.readReview(id))?.marks[0]?.quote).toBe('nul and half an emoji \ufffd');
  });

  it.each([
    ['a comment that is too long', { body: 'x'.repeat(10_001) }],
    ['an area without height', { kind: 'area', geometry: { quad: [0, 0, 10, 0, 10, 0.4, 0, 0.4] } }],
    ['a highlight without lines', { kind: 'highlight', geometry: { quads: [] } }],
    ['a position that is not a number', { kind: 'note', geometry: { point: [Number.NaN, 1] } }],
    ['a page that does not exist', { pageIndex: -1 }],
    ['an unknown color', { color: 'mauve' }],
  ])('refuses %s', async (_name, change) => {
    const { id } = await importPdf();
    await expect(commands.createMark(id, { ...note('x'), ...change } as never)).rejects.toMatchObject({ code: 'invalid' });
    expect(await db.annotations.count()).toBe(0);
  });

  it('refuses an empty reply', async () => {
    const { id } = await importPdf();
    const mark = await commands.createMark(id, note('thread'));
    await expect(commands.createReply(id, mark, ' \n ')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('the library', () => {
  it('counts discussions from the stored marks and sorts by last use', async () => {
    const first = await importPdf('1', 'first.pdf');
    const second = await importPdf('2', 'second.pdf');
    const mark = await commands.createMark(first.id, note('a'));
    await commands.createMark(first.id, note('b'));
    await commands.setResolved(first.id, mark, true, 1);
    expect((await local.listDocuments()).map((entry) => entry.document.id)).toEqual([second.id, first.id]);
    await local.touchLastOpened(first.id);
    expect(await local.listDocuments()).toMatchObject([
      { document: { id: first.id }, openThreads: 1, resolvedThreads: 1, counts: { unsent: 0, refused: 0 } },
      { document: { id: second.id }, openThreads: 0, resolvedThreads: 0 },
    ]);
  });

  it('renames a document and rejects empty or endless titles', async () => {
    const { id } = await importPdf();
    await local.rename(id, '  Final   version ');
    expect(await local.getDocument(id)).toMatchObject({ title: 'Final   version', originalName: 'report.pdf' });
    await expect(local.rename(id, '   ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(local.rename(id, 'x'.repeat(201))).rejects.toMatchObject({ code: 'invalid' });
  });

  it('removes a local document completely and leaves others alone', async () => {
    const first = await importPdf('1');
    const second = await importPdf('2');
    for (const { id } of [first, second]) await commands.createReply(id, await commands.createMark(id, note('x')), 'y');
    expect(await local.removeLocalCopy(first.id)).toEqual({ removed: true, discarded: 0 });
    for (const table of [db.documents, db.files, db.annotations, db.replies]) expect(await table.count()).toBe(1);
    expect((await local.readReview(second.id))?.marks).toHaveLength(1);
  });
});

describe('profiles', () => {
  const shared = (store: ProfileStore, id: string): DocumentRecord => ({
    profileId: store.profileId, id, mode: 'shared', title: 'Shared', originalName: 'shared.pdf', sha256: 'a'.repeat(64),
    sizeBytes: 1, pageCount: 1, createdAt: 't', modifiedAt: 't', lastOpenedAt: null, hasLocalCopy: true, role: 'reviewer',
    access: 'active', ownerId: BOB.id, ownerName: 'Bob', publishedAt: 't', publishKey: null, cursor: 0, serverSequence: 0,
    serverThreads: null, publish: null,
  });

  it('hides the documents, marks and outboxes of other profiles, even for the same document', async () => {
    const alice = ProfileStore.account(db, ALICE);
    const bob = ProfileStore.account(db, BOB);
    await db.documents.bulkAdd([shared(alice, 'doc'), shared(bob, 'doc')]);
    const mark = await new ReviewCommands(alice).createMark('doc', note('by alice'));

    expect((await alice.readReview('doc'))?.marks).toMatchObject([{ id: mark, authorName: 'Alice', pending: true }]);
    expect((await bob.readReview('doc'))?.marks).toEqual([]);
    expect(await bob.unsynchronizedCount()).toBe(0);
    expect(await local.listDocuments()).toEqual([]);
    expect(await local.getDocument('doc')).toBeNull();
    await expect(new ReviewCommands(bob).deleteMark('doc', mark, 0)).rejects.toMatchObject({ code: 'not_found' });
    await expect(alice.scope('doc').putOperation({ ...(await db.outbox.toArray())[0]!, profileId: bob.profileId })).rejects.toMatchObject({ code: 'wrong_profile' });
  });

  it('asks before unsynchronized changes are lost', async () => {
    const alice = ProfileStore.account(db, ALICE);
    await rememberAccount(db, ALICE);
    await db.documents.bulkAdd([shared(alice, 'one'), shared(alice, 'two')]);
    await new ReviewCommands(alice).createMark('one', note('unsent'));

    expect(await alice.removeLocalCopy('one')).toEqual({ removed: false, unsynchronized: 1 });
    expect(await alice.removeLocalCopy('two')).toEqual({ removed: true, discarded: 0 });
    // Still accessible on the server, so it stays listed without its content.
    expect(await alice.getDocument('two')).toMatchObject({ hasLocalCopy: false });
    expect(await alice.clearProfile()).toEqual({ removed: false, unsynchronized: 1 });
    expect(await db.outbox.count()).toBe(1);
    expect(await rememberedAccount(db)).toEqual(ALICE);

    await importPdf('local document stays');
    expect(await alice.clearProfile({ discardUnsynchronized: true })).toEqual({ removed: true, discarded: 1 });
    expect(await db.outbox.count()).toBe(0);
    expect((await db.documents.toArray()).map((document) => document.profileId)).toEqual(['local']);
    expect(await rememberedAccount(db)).toBeNull();
  });
});
