import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberAccount, rememberedAccount } from '../../src/storage/accountMeta';
import { ProfileStore } from '../../src/storage/profileStore';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { POLL_INTERVAL_MS } from '../../src/sync/manager';
import { FakeBrowser, isComplete, isPull, isPush } from './support/fakeBrowser';
import { FakeServer, type FakeRequest, type ServerUser } from './support/fakeServer';
import { note, openTestDb } from './support/fixtures';
import { SharedByTabs, Tab } from './support/tab';

let server: FakeServer;
let alice: ServerUser;
let bob: ServerUser;
let documentId: string;
let browser: FakeBrowser;
let shared: SharedByTabs;

const isList = (request: FakeRequest): boolean => request.method === 'GET' && request.path === 'documents';
const isSession = (request: FakeRequest): boolean => request.path === 'auth/session';
const isFile = (request: FakeRequest): boolean => request.path.endsWith('/file');

beforeEach(async () => {
  server = new FakeServer();
  alice = server.addUser('alice');
  bob = server.addUser('bob');
  documentId = server.addDocument(alice, [[bob, 'reviewer']]);
  browser = new FakeBrowser(server, alice);
  shared = new SharedByTabs(await openTestDb(), browser);
});

async function openTab(options?: { live?: boolean }): Promise<Tab> {
  const tab = new Tab(shared, options);
  await tab.services.start();
  return tab;
}

async function openDocument(options?: { live?: boolean }): Promise<Tab> {
  const tab = await openTab(options);
  await tab.services.library.download(tab.store, documentId);
  tab.services.sync.setActiveDocument(documentId);
  await becomes(tab, 'Up to date');
  return tab;
}

const becomes = (tab: Tab, label: string): Promise<void> =>
  vi.waitFor(async () => expect((await tab.status(documentId)).label).toBe(label));

/** Bob writes a mark from somewhere else. */
async function remoteNote(body: string): Promise<void> {
  const other = new SharedByTabs(await openTestDb(), new FakeBrowser(server, bob));
  const tab = new Tab(other);
  await tab.services.start();
  await tab.services.library.download(tab.store, documentId);
  await tab.commands.createMark(documentId, note(body));
  await becomes(tab, 'Up to date');
}

describe('synchronizing in the background', () => {
  it('starts by itself after a download and after every edit', async () => {
    const tab = await openDocument();
    await tab.commands.createMark(documentId, note('hello'));
    expect((await tab.status(documentId)).label).not.toBe('Up to date');
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'hello', authorId: alice.id }]);
  });

  it('polls the open document while the tab is visible, without a live connection', async () => {
    const tab = await openDocument();
    await remoteNote('from bob');
    expect(await tab.texts(documentId)).toEqual([]);
    tab.clock.advance(POLL_INTERVAL_MS);
    await vi.waitFor(async () => expect(await tab.texts(documentId)).toEqual(['from bob']));

    tab.page.emit('hidden');
    const pulls = browser.count(isPull);
    tab.clock.advance(10 * POLL_INTERVAL_MS);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(browser.count(isPull)).toBe(pulls);

    await remoteNote('while hidden');
    tab.page.emit('visible');
    await vi.waitFor(async () => expect(await tab.texts(documentId)).toHaveLength(2));
  });

  it('does not poll from a tab that was opened in the background', async () => {
    const tab = new Tab(shared);
    tab.page.visible = false;
    await tab.services.start();
    expect(tab.clock.pendingDelays).toEqual([]);
    tab.page.emit('visible');
    expect(tab.clock.pendingDelays).toEqual([POLL_INTERVAL_MS]);
  });

  it('follows documents that are not open through the document list', async () => {
    const tab = await openDocument();
    tab.services.sync.setActiveDocument(null);
    await remoteNote('from bob');
    tab.clock.advance(POLL_INTERVAL_MS);
    await vi.waitFor(async () => expect(await tab.texts(documentId)).toEqual(['from bob']));
  });

  it('reacts to live notifications about changes, titles and access', async () => {
    const owner = await openDocument({ live: true });
    const bobsBrowser = new SharedByTabs(await openTestDb(), new FakeBrowser(server, bob));
    const reviewer = new Tab(bobsBrowser, { live: true });
    await reviewer.services.start();
    await reviewer.services.library.download(reviewer.store, documentId);
    await becomes(reviewer, 'Up to date');

    await reviewer.commands.createMark(documentId, note('from bob'));
    await vi.waitFor(async () => expect(await owner.texts(documentId)).toEqual(['from bob']));

    await owner.services.library.rename(owner.store, documentId, 'New title');
    await vi.waitFor(async () => expect((await reviewer.review(documentId)).document.title).toBe('New title'));

    server.setRole(documentId, bob, 'viewer');
    await vi.waitFor(async () => expect((await reviewer.review(documentId)).document.role).toBe('viewer'));
    server.setRole(documentId, bob, null);
    await vi.waitFor(async () => expect((await reviewer.status(documentId)).state).toBe('attention'));
    expect(await reviewer.texts(documentId)).toEqual(['from bob']);
  });

  it('claims to be up to date only after a pull since the connection came back', async () => {
    const tab = await openDocument();
    browser.offline = true;
    tab.page.emit('offline');
    expect((await tab.status(documentId)).label).toBe('Offline');

    await tab.commands.createMark(documentId, note('written offline'));
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)?.phase).toBe('waiting'));
    expect(await tab.status(documentId)).toMatchObject({ label: 'Offline', pendingCount: 1 });

    browser.offline = false;
    const pull = browser.holdNext(isPull);
    tab.page.emit('online');
    await pull.waiting;
    expect((await tab.status(documentId)).label).toBe('Synchronizing');
    pull.release();
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toHaveLength(1);
  });

  it('does not wait for the next poll when the live connection cannot be restored', async () => {
    const tab = await openDocument({ live: true });
    browser.offline = true;
    tab.live.attempt('failed');
    await becomes(tab, 'Offline');
    await tab.commands.createMark(documentId, note('written meanwhile'));

    // No clock moves here: the server answers again, so nothing waits for its next attempt.
    browser.offline = false;
    tab.live.attempt('connected');
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'written meanwhile' }]);

    tab.page.emit('hidden');
    const pulls = browser.count(isPull);
    tab.live.attempt('failed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(browser.count(isPull)).toBe(pulls);
  });

  it('sends what a tab left behind that was closed right after an edit', async () => {
    const tab = await openDocument();
    tab.services.sync.setActiveDocument(null);
    const closed = new ReviewCommands(ProfileStore.account(shared.db, alice));
    await closed.createMark(documentId, note('last words'));
    tab.clock.advance(POLL_INTERVAL_MS);
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'last words' }]);
  });

  it('stops when a copy is removed in another tab', async () => {
    const [first, second] = [await openDocument(), await openTab()];
    await vi.waitFor(() => expect(second.services.sync.getState(documentId)).not.toBeNull());
    await first.store.removeLocalCopy(documentId);
    await vi.waitFor(() => {
      expect(first.services.sync.getState(documentId)).toBeNull();
      expect(second.services.sync.getState(documentId)).toBeNull();
    });
    expect(second.live.watched.size).toBe(0);
  });
});

describe('starting', () => {
  it('without a connection shows the remembered account and catches up later by itself', async () => {
    await (await openDocument()).services.stop();
    browser.offline = true;
    const tab = await openTab();
    expect(tab.services.session.state).toMatchObject({ status: 'offline', user: { id: alice.id }, limits: null });
    await tab.commands.createMark(documentId, note('written offline'));
    expect((await tab.status(documentId)).label).toBe('Offline');
    expect((await tab.store.readFileBytes(documentId)).length).toBeGreaterThan(0);

    tab.clock.advance(1000);
    await vi.waitFor(() => expect(tab.clock.pendingDelays).toHaveLength(1));
    browser.offline = false;
    tab.clock.advance(60_000);
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'written offline' }]);
  });

  it('with an ended session keeps the documents readable and asks to sign in', async () => {
    const before = await openDocument();
    await before.commands.createMark(documentId, note('synchronized'));
    await becomes(before, 'Up to date');
    await before.services.stop();
    browser.userId = null;

    const tab = await openTab();
    expect(tab.services.session.state).toMatchObject({ status: 'expired', user: { username: 'alice' } });
    expect((await tab.status(documentId)).label).toBe('Sign in to synchronize');
    await tab.commands.createMark(documentId, note('written meanwhile'));
    await tab.services.session.login({ username: 'alice', password: alice.password });
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toHaveLength(2);
  });

  it('for the first time needs no account', async () => {
    browser.userId = null;
    const tab = await openTab();
    expect(tab.services.session.state).toMatchObject({ status: 'anonymous', user: null, profileId: 'local' });
    expect(tab.services.session.account).toBeNull();
    expect(browser.count(isList)).toBe(0);
  });

  it('continues a publication that was interrupted', async () => {
    const first = await openTab();
    const local = ProfileStore.local(shared.db);
    const document = await local.importDocument({ file: new Blob(['%PDF-1.7']), originalName: 'a.pdf', pageCount: 1 });
    await new ReviewCommands(local).createMark(document.id, note('mine'));
    browser.failNext(isComplete, 503);
    await expect(first.services.publisher.publish(document.id)).rejects.toThrow();
    // Until it is finished, only the local document is listed.
    await first.services.library.refresh(first.store);
    expect((await first.store.listDocuments()).map((entry) => entry.document.id)).toEqual([documentId]);
    await first.services.stop();

    const second = await openTab();
    await vi.waitFor(async () => expect(await second.store.findPublished(document.id)).not.toBeNull());
    expect(await local.listDocuments()).toEqual([]);
  });
});

describe('accounts', () => {
  it('switches profiles when another tab signs in, without mixing their changes', async () => {
    const tab = await openDocument();
    const other = await openTab();
    // Alice's change cannot leave before she is replaced, whichever tab tries.
    browser.intercept = (request, forward) => (isPush(request) ? new Response('', { status: 503 }) : forward());
    await tab.commands.createMark(documentId, note('by alice'));
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)?.phase).toBe('waiting'));

    browser.intercept = null;
    await other.services.session.login({ username: 'bob', password: bob.password });
    await vi.waitFor(() => expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { id: bob.id } }));
    await vi.waitFor(async () => expect(await tab.store.listDocuments()).toHaveLength(1));
    expect(await tab.store.readReview(documentId)).toBeNull();
    await tab.services.library.download(tab.store, documentId);
    await becomes(tab, 'Up to date');
    tab.services.sync.retryNow();
    await tab.commands.createMark(documentId, note('by bob'));
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'by bob', authorId: bob.id }]);

    await other.services.session.login({ username: 'alice', password: alice.password });
    await vi.waitFor(() => expect(tab.services.session.state.user?.id).toBe(alice.id));
    await becomes(tab, 'Up to date');
    const authors = Object.fromEntries(server.state(documentId).annotations.map(({ body, authorId }) => [body, authorId]));
    expect(authors).toEqual({ 'by alice': alice.id, 'by bob': bob.id });
  });

  it('notices a new account even without a message from the other tab', async () => {
    const tab = await openDocument();
    browser.userId = bob.id;
    await tab.commands.createMark(documentId, note('by alice'));
    await vi.waitFor(() => expect(tab.services.session.state.user?.id).toBe(bob.id));
    expect(server.state(documentId).annotations).toEqual([]);
    expect(await ProfileStore.account(shared.db, alice).unsynchronizedCount()).toBe(1);
  });

  it('keeps the current account when signing in fails', async () => {
    const tab = await openDocument();
    await expect(tab.services.session.login({ username: 'bob', password: 'wrong' })).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { id: alice.id } });
    await tab.commands.createMark(documentId, note('still works'));
    await becomes(tab, 'Up to date');
  });

  it('is not signed out again by an answer from before the sign-in', async () => {
    browser.userId = null;
    const tab = await openTab();
    const session = browser.holdNext((request) => request.path === 'auth/session', 'after');
    const reload = tab.services.session.load();
    await session.waiting;
    await tab.services.session.login({ username: 'alice', password: alice.password });
    session.release();
    await reload;
    expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { id: alice.id } });
  });

  it('follows a switch that another tab announces while an older answer is still on its way', async () => {
    const [tab, other] = [await openTab(), await openTab()];
    const session = browser.holdNext(isSession, 'after');
    const reload = tab.services.session.load();
    await session.waiting;
    await other.services.session.login({ username: 'bob', password: bob.password });
    session.release();
    await reload;
    expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { id: bob.id } });
    expect(await rememberedAccount(shared.db)).toMatchObject({ id: bob.id });
  });

  it('do not get each other\'s document list when a switch was never announced', async () => {
    const tab = await openDocument();
    const bobsOwn = server.addDocument(bob);
    server.setRole(documentId, bob, null);
    // The tab that signed in was closed before it could tell anybody.
    browser.userId = bob.id;
    await tab.services.sync.refreshLibrary();
    const alices = ProfileStore.account(shared.db, alice);
    expect(await alices.listDocuments()).toMatchObject([{ document: { id: documentId, role: 'owner', access: 'active' } }]);
    await vi.waitFor(async () => {
      expect(tab.services.session.state.user?.id).toBe(bob.id);
      expect((await tab.store.listDocuments()).map((entry) => entry.document.id)).toEqual([bobsOwn]);
    });
  });

  it('do not download each other\'s documents when a switch was never announced', async () => {
    const tab = await openTab();
    browser.userId = bob.id;
    await expect(tab.services.library.download(tab.store, documentId)).rejects.toMatchObject({ code: 'account_changed' });
    expect(await shared.db.files.count()).toBe(0);
  });

  it('repair themselves when another tab remembered an outdated account', async () => {
    const tab = await openTab();
    await rememberAccount(shared.db, bob);
    await tab.services.sync.refreshLibrary();
    await vi.waitFor(async () => expect(await rememberedAccount(shared.db)).toMatchObject({ id: alice.id }));
    await tab.services.sync.refreshLibrary();
    expect(tab.services.sync.libraryError).toBeNull();
  });

  it('keep synchronizing while an attempt to sign in to another one is refused', async () => {
    const tab = await openDocument();
    const login = browser.holdNext((request) => request.path === 'auth/login');
    const attempt = tab.services.session.login({ username: 'bob', password: 'wrong' });
    await login.waiting;
    await tab.commands.createMark(documentId, note('meanwhile'));
    await becomes(tab, 'Up to date');
    login.release();
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_credentials' });
    await tab.commands.createMark(documentId, note('afterwards'));
    await becomes(tab, 'Up to date');
    expect(server.state(documentId).annotations).toHaveLength(2);
  });

  it('registers and starts with an empty library', async () => {
    const tab = await openTab();
    await tab.services.session.register({ username: 'carol', displayName: 'Carol', password: 'long enough password' });
    expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { username: 'carol' }, limits: { documentsPerUser: 20 } });
    expect(await tab.store.listDocuments()).toEqual([]);
  });
});

describe('signing out', () => {
  it('is refused while changes exist only on this device, and synchronizing goes on', async () => {
    const tab = await openDocument();
    browser.failNext(isPush, 503);
    await tab.commands.createMark(documentId, note('unsent'));
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)?.phase).toBe('waiting'));
    expect(await tab.services.session.logout()).toEqual({ signedOut: false, unsynchronized: 1 });
    expect(browser.userId).toBe(alice.id);
    tab.services.sync.retryNow(documentId);
    await becomes(tab, 'Up to date');
  });

  it('removes the account from this browser and from other tabs, but not local documents', async () => {
    const [tab, other] = [await openDocument(), await openTab()];
    const local = ProfileStore.local(shared.db);
    await local.importDocument({ file: new Blob(['%PDF-1.7']), originalName: 'a.pdf', pageCount: 1 });
    expect(await tab.services.session.logout()).toEqual({ signedOut: true });
    expect(tab.services.session.state).toMatchObject({ status: 'anonymous', user: null, profileId: 'local' });
    await vi.waitFor(() => expect(other.services.session.state.status).toBe('anonymous'));
    expect(browser.userId).toBeNull();
    expect((await shared.db.documents.toArray()).map((document) => document.mode)).toEqual(['local']);
    expect([await shared.db.annotations.count(), await shared.db.outbox.count(), await shared.db.files.count()]).toEqual([0, 0, 1]);
    expect(await rememberedAccount(shared.db)).toBeNull();
  });

  it('discards unsent changes only on request', async () => {
    const tab = await openDocument();
    browser.failNext(isPush, 503);
    await tab.commands.createMark(documentId, note('unsent'));
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)?.phase).toBe('waiting'));
    expect(await tab.services.session.logout({ discardUnsynchronized: true })).toEqual({ signedOut: true });
    expect(await shared.db.outbox.count()).toBe(0);
    expect(server.state(documentId).annotations).toEqual([]);
  });

  it('changes nothing without a connection, because only the server can end the session', async () => {
    const tab = await openDocument();
    browser.offline = true;
    await expect(tab.services.session.logout()).rejects.toMatchObject({ kind: 'network' });
    expect(tab.services.session.state.status).toBe('signed-in');
    expect(await tab.store.getDocument(documentId)).toMatchObject({ hasLocalCopy: true });
    browser.offline = false;
    await tab.commands.createMark(documentId, note('goes on'));
    await tab.services.retryNow();
    await becomes(tab, 'Up to date');
  });

  it('tells other tabs that the session has ended even if a last edit keeps the documents here', async () => {
    const [tab, other] = [await openDocument(), await openTab()];
    const logout = browser.holdNext((request) => request.path === 'auth/logout', 'after');
    const result = tab.services.session.logout();
    await logout.waiting;
    // Written by a third tab that is closed at once, so nothing else makes the other one ask.
    await new ReviewCommands(ProfileStore.account(shared.db, alice)).createMark(documentId, note('at the last moment'));
    logout.release();
    expect(await result).toEqual({ signedOut: false, unsynchronized: 1 });
    expect(tab.services.session.state).toMatchObject({ status: 'expired', user: { id: alice.id } });
    await vi.waitFor(() => expect(other.services.session.state.status).toBe('expired'));
    expect((await other.status(documentId)).label).toBe('Sign in to synchronize');
  });

  it('continues with the account that meanwhile signed in from another tab', async () => {
    const tab = await openDocument();
    browser.userId = bob.id;
    expect(await tab.services.session.logout()).toEqual({ signedOut: true });
    await vi.waitFor(() => expect(tab.services.session.state).toMatchObject({ status: 'signed-in', user: { id: bob.id } }));
    expect(browser.userId).toBe(bob.id);
    expect(await ProfileStore.account(shared.db, alice).listDocuments()).toEqual([]);
  });

  it('is final for downloads that finish later in another tab', async () => {
    const [tab, other] = [await openTab(), await openTab()];
    const file = browser.holdNext(isFile, 'after');
    const download = other.services.library.download(other.store, documentId);
    await file.waiting;
    await tab.services.session.logout();
    file.release();
    await expect(download).rejects.toMatchObject({ code: 'wrong_profile' });
    expect([await shared.db.documents.count(), await shared.db.files.count()]).toEqual([0, 0]);
  });
});

describe('the library of shared documents', () => {
  it('lists documents before they are downloaded', async () => {
    const tab = await openTab();
    await vi.waitFor(async () =>
      expect(await tab.store.listDocuments()).toMatchObject([
        { document: { id: documentId, mode: 'shared', role: 'owner', hasLocalCopy: false, access: 'active' }, openThreads: 0 },
      ]),
    );
  });

  it('keeps a copy of a document that is no longer shared, and forgets one without a copy', async () => {
    browser.userId = bob.id;
    const second = server.addDocument(alice, [[bob, 'viewer']]);
    const tab = await openDocument();
    await vi.waitFor(async () => expect(await tab.store.listDocuments()).toHaveLength(2));
    server.setRole(documentId, bob, null);
    server.setRole(second, bob, null);
    await tab.services.sync.refreshLibrary();
    expect(await tab.store.listDocuments()).toMatchObject([{ document: { id: documentId, access: 'revoked', hasLocalCopy: true } }]);

    server.setRole(documentId, bob, 'reviewer');
    await tab.services.sync.refreshLibrary();
    expect(await tab.store.getDocument(documentId)).toMatchObject({ access: 'active' });
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)).not.toBeNull());
  });

  it('does not take a document for revoked that was added while the list was loading', async () => {
    const tab = await openTab();
    await tab.services.sync.refreshLibrary();
    const list = browser.holdNext(isList, 'after');
    const refresh = tab.services.sync.refreshLibrary();
    await list.waiting;
    const added = server.addDocument(alice);
    await tab.services.library.download(tab.store, added);
    list.release();
    await refresh;
    expect(await tab.store.getDocument(added)).toMatchObject({ access: 'active', hasLocalCopy: true });
  });

  it('is loaded again when something changed while it was loading', async () => {
    const tab = await openTab();
    await tab.services.sync.refreshLibrary();
    const list = browser.holdNext(isList, 'after');
    void tab.services.sync.refreshLibrary();
    await list.waiting;
    const added = server.addDocument(alice);
    const second = tab.services.sync.refreshLibrary();
    list.release();
    await second;
    expect(await tab.store.getDocument(added)).not.toBeNull();
  });

  it('keeps the newer copy when the same document is downloaded twice at once', async () => {
    const tab = await openTab();
    const file = browser.holdNext(isFile, 'after');
    const slow = tab.services.library.download(tab.store, documentId);
    await file.waiting;
    await remoteNote('from bob');
    await tab.services.library.download(tab.store, documentId);
    await becomes(tab, 'Up to date');
    file.release();
    expect(await slow).toMatchObject({ cursor: 1 });
    expect(await tab.texts(documentId)).toEqual(['from bob']);
    expect((await tab.status(documentId)).label).toBe('Up to date');
  });

  it('does not claim that other documents are up to date when the server is out of reach', async () => {
    const tab = await openDocument();
    tab.services.sync.setActiveDocument(null);
    // The browser itself has not noticed anything.
    browser.offline = true;
    tab.clock.advance(POLL_INTERVAL_MS);
    await becomes(tab, 'Offline');
    browser.offline = false;
    tab.clock.advance(60_000);
    await becomes(tab, 'Up to date');
  });

  it('reports why the list could not be refreshed', async () => {
    const tab = await openTab();
    await tab.services.sync.refreshLibrary();
    browser.failNext(isList, 503);
    await tab.services.sync.refreshLibrary();
    expect(tab.services.sync.libraryError).toEqual(expect.any(String));
    await tab.services.sync.refreshLibrary();
    expect(tab.services.sync.libraryError).toBeNull();
  });

  it('stores marks and original together or not at all', async () => {
    await remoteNote('from bob');
    const tab = await openTab();
    browser.failNext(isFile, 503);
    await expect(tab.services.library.download(tab.store, documentId)).rejects.toMatchObject({ status: 503 });
    expect([await shared.db.annotations.count(), await shared.db.files.count()]).toEqual([0, 0]);
    const document = await tab.services.library.download(tab.store, documentId);
    expect(document).toMatchObject({ hasLocalCopy: true, cursor: 1 });
    expect(await tab.texts(documentId)).toEqual(['from bob']);
  });

  it('deletes a shared document for everyone, but not over unsent changes', async () => {
    const tab = await openDocument();
    browser.failNext(isPush, 503);
    await tab.commands.createMark(documentId, note('unsent'));
    await vi.waitFor(() => expect(tab.services.sync.getState(documentId)?.phase).toBe('waiting'));
    expect(await tab.services.library.delete(tab.store, documentId)).toEqual({ removed: false, unsynchronized: 1 });
    expect(server.documents.size).toBe(1);
    expect(await tab.services.library.delete(tab.store, documentId, { discardUnsynchronized: true })).toEqual({ removed: true, discarded: 1 });
    expect(server.documents.size).toBe(0);
    expect([await shared.db.documents.count(), await shared.db.files.count(), await shared.db.outbox.count()]).toEqual([0, 0, 0]);
  });

  it('lists a document as soon as its invitation is accepted', async () => {
    browser.userId = bob.id;
    server.setRole(documentId, bob, null);
    const tab = await openTab();
    browser.intercept = (request, forward) => {
      if (request.path !== 'invitations/accept') return forward();
      expect(request.body).toEqual({ token: 'token' });
      server.setRole(documentId, bob, 'reviewer');
      const { response } = server.handle({ ...request, method: 'GET', path: `documents/${documentId}` }, bob.id);
      return new Response(response.body && response.body.pipeThrough(wrap('{"alreadyMember":false,"document":', '}')));
    };
    const accepted = await tab.services.library.acceptInvitation(tab.store, 'token');
    expect(accepted).toMatchObject({ alreadyMember: false, document: { id: documentId, role: 'reviewer', hasLocalCopy: false } });
    expect(await tab.store.listDocuments()).toHaveLength(1);
  });
});

function wrap(before: string, after: string): TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  return new TransformStream({
    start: (controller) => controller.enqueue(encoder.encode(before)),
    flush: (controller) => controller.enqueue(encoder.encode(after)),
  });
}
