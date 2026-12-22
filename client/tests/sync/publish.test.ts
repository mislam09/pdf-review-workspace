import { beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';
import { rememberAccount } from '../../src/storage/accountMeta';
import type { ReviewDb } from '../../src/storage/db';
import { ProfileStore, type AccountContext } from '../../src/storage/profileStore';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { Publisher, type PublishProgress } from '../../src/sync/publish';
import { inMemoryLocks } from '../../src/sync/singleFlight';
import { FakeBrowser, isComplete, isDelete, isPush, isSnapshot, isUpload } from './support/fakeBrowser';
import { KillSwitch } from './support/killSwitch';
import { FakeServer, type FakeRequest, type ServerUser } from './support/fakeServer';
import { highlight, note, openTestDb, tickingEnvironment } from './support/fixtures';
import { TestClock } from './support/testClock';

let server: FakeServer;
let alice: ServerUser;
let browser: FakeBrowser;
let db: ReviewDb;
let local: ProfileStore;
let commands: ReviewCommands;
let account: AccountContext | null;
let publisher: Publisher;
let localId: string;
let markId: string;

const locks = inMemoryLocks();

/** What remains after closing the application: the database, the cookie, and nothing else. */
function openPublisher(connection = db, fetcher = browser.fetch): Publisher {
  const api = new ApiClient({ baseUrl: '/', fetch: fetcher });
  api.expectUser(browser.userId);
  return new Publisher({
    local: ProfileStore.local(connection, local.environment),
    account: () => account && { user: account.user, store: ProfileStore.account(connection, account.user) },
    api,
    locks,
    clock: new TestClock(),
  });
}

/** A publisher in a tab that closes after a number of database and network operations. */
async function openMortalPublisher(steps: number): Promise<{ mortal: Publisher; life: KillSwitch }> {
  const life = new KillSwitch();
  const connection = await life.openDb(db.name);
  life.killAfter(steps);
  return { mortal: openPublisher(connection, life.wrapFetch(browser.fetch)), life };
}

/** Runs `attempt` in tabs that close after 1, 2, 3 … steps, until one lives long enough to finish. */
async function closeAfterEveryStep(attempt: (mortal: Publisher) => Promise<unknown>, afterwards: () => Promise<void>): Promise<number> {
  for (let steps = 1; ; steps += 1) {
    const { mortal, life } = await openMortalPublisher(steps);
    await attempt(mortal).catch((error: unknown) => {
      if (!life.dead) throw error;
    });
    if (!life.dead) return steps;
    await afterwards();
  }
}

beforeEach(async () => {
  server = new FakeServer();
  alice = server.addUser('alice');
  browser = new FakeBrowser(server, alice);
  db = await openTestDb();
  await rememberAccount(db, alice);
  local = ProfileStore.local(db, tickingEnvironment());
  commands = new ReviewCommands(local);
  account = { user: alice, store: ProfileStore.account(db, alice) };
  publisher = openPublisher();

  await prepareDocument();
});

async function prepareDocument(): Promise<void> {
  const document = await local.importDocument({ file: new Blob(['%PDF-1.7 draft']), originalName: 'draft.pdf', pageCount: 5 });
  localId = document.id;
  markId = await commands.createMark(localId, highlight('first', 'quoted'));
  await commands.setResolved(localId, markId, true, 1);
  await commands.createReply(localId, markId, 'a reply');
  await commands.createMark(localId, note('second'));
}

/** The document exists once, shared, with every mark exactly once, and nothing is left over. */
async function expectPublished(documentId: string): Promise<void> {
  expect([...server.documents.keys()]).toEqual([documentId]);
  const document = server.document(documentId);
  expect(document.publishedAt).not.toBeNull();
  expect(document.changes).toHaveLength(4);
  const { annotations, replies } = server.state(documentId);
  expect(annotations.map(({ body, resolved, quote }) => [body, resolved, quote]).sort()).toEqual([
    ['first', true, 'quoted'],
    ['second', false, null],
  ]);
  expect(replies).toMatchObject([{ annotationId: markId, body: 'a reply', authorName: 'Alice' }]);

  expect(await local.getDocument(localId)).toBeNull();
  const review = await account!.store.readReview(documentId);
  expect(review).toMatchObject({
    document: { mode: 'shared', role: 'owner', publish: null, publishKey: localId, cursor: 4, serverSequence: 4, title: 'draft' },
    counts: { unsent: 0, acknowledged: 0, refused: 0 },
  });
  expect(review?.marks.map(({ body, authorName, isMine }) => [body, authorName, isMine])).toEqual([
    ['first', 'Alice', true],
    ['second', 'Alice', true],
  ]);
  expect(new TextDecoder().decode(await account!.store.readFileBytes(documentId))).toBe('%PDF-1.7 draft');
  for (const [table, count] of [[db.documents, 1], [db.files, 1], [db.annotations, 2], [db.replies, 1], [db.outbox, 0]] as const) {
    expect(await table.count()).toBe(count);
  }
  expect(await account!.store.findPublished(localId)).toMatchObject({ id: documentId });
}

describe('publishing', () => {
  it('turns the local document into a shared one', async () => {
    const outcome = await publisher.publish(localId);
    expect(outcome).toMatchObject({ status: 'published' });
    await expectPublished((outcome as { documentId: string }).documentId);
    expect(publisher.getProgress(localId)).toBeNull();
  });

  it('reports real progress and nothing that it does not know', async () => {
    const seen: PublishProgress[] = [];
    publisher.subscribe(() => {
      const progress = publisher.getProgress(localId);
      if (progress) seen.push(progress);
    });
    await publisher.publish(localId);
    expect([...new Set(seen.map((progress) => progress.step))]).toEqual(['uploading', 'ingesting', 'completing']);
    // fetch() cannot observe an upload, and this environment has no XMLHttpRequest.
    expect(seen.filter((progress) => progress.step === 'uploading').every((progress) => progress.sentBytes === null)).toBe(true);
    const accepted = seen.filter((progress) => progress.step === 'ingesting').map((progress) => progress.acceptedOperations);
    expect(accepted).toEqual([...accepted].sort((a, b) => a - b));
    expect(accepted.at(0)).toBe(0);
    expect(accepted.at(-1)).toBe(4);
  });

  it('pauses editing until it is finished or cancelled', async () => {
    const push = browser.holdNext(isPush);
    const outcome = publisher.publish(localId);
    await push.waiting;
    await expect(commands.createMark(localId, note('too late'))).rejects.toMatchObject({ code: 'publishing' });
    await expect(commands.updateMark(localId, markId, { body: 'x' }, 2)).rejects.toMatchObject({ code: 'publishing' });
    expect((await local.readReview(localId))?.marks[0]?.permissions).toEqual({ edit: false, delete: false, resolve: false, reply: false });
    push.release();
    await outcome;
  });

  it('runs once, however often it is started', async () => {
    const otherTab = openPublisher();
    const outcomes = await Promise.all([publisher.publish(localId), publisher.publish(localId), otherTab.publish(localId)]);
    expect(new Set(outcomes.map((outcome) => JSON.stringify(outcome))).size).toBe(1);
    expect(browser.count(isUpload)).toBe(1);
  });

  it('needs an account', async () => {
    account = null;
    await expect(publisher.publish(localId)).rejects.toMatchObject({ name: 'PublishError', code: 'signed_out' });
    expect((await local.getDocument(localId))?.publish).toBeNull();
    await commands.createMark(localId, note('still editable'));
  });
});

describe('interruptions', () => {
  const steps: [string, (request: FakeRequest) => boolean][] = [
    ['upload', isUpload],
    ['marks', isPush],
    ['completion', isComplete],
    ['snapshot', isSnapshot],
  ];

  it.each(steps.flatMap(([name, matches]) => [
    { name, matches, lost: 'request' as const },
    { name, matches, lost: 'response' as const },
  ]))('continue after a restart when the $lost of the $name was lost', async ({ matches, lost }) => {
    if (lost === 'request') browser.failNext(matches, 502);
    else browser.dropNextResponse(matches);
    await expect(publisher.publish(localId)).rejects.toMatchObject({ name: 'ApiError' });
    const interrupted = await local.getDocument(localId);
    expect(interrupted?.publish).toMatchObject({ ownerUserId: alice.id, error: { retryable: true } });

    publisher = openPublisher();
    const outcome = await publisher.publish(localId);
    expect(outcome.status).toBe('published');
    await expectPublished((outcome as { documentId: string }).documentId);
  });

  it.each(steps)('continue after the application was closed during the %s', async (_name, matches) => {
    const held = browser.holdNext(matches, 'after');
    const running = publisher.publish(localId);
    await held.waiting;
    const paused = publisher.pause();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await paused;
    held.release();
    // Closing is not a failure, so none is shown.
    expect((await local.getDocument(localId))?.publish?.error).toBeNull();

    publisher = openPublisher();
    await publisher.resumeInterrupted();
    const [documentId] = server.documents.keys();
    await expectPublished(documentId!);
  });

  it('continue wherever the tab was closed, without a trace of the interruption', async () => {
    const importAgain = async (): Promise<void> => {
      server.documents.clear();
      await ProfileStore.account(db, alice).clearProfile();
      await rememberAccount(db, alice);
      for (const { document } of await local.listDocuments()) await local.removeLocalCopy(document.id);
      await prepareDocument();
    };
    const steps = await closeAfterEveryStep(
      (mortal) => mortal.publish(localId),
      async () => {
        // A tab can also close after everything was done, but before it could say so.
        const finished = await account!.store.findPublished(localId);
        const outcome = finished ? { documentId: finished.id } : await openPublisher().publish(localId);
        await expectPublished((outcome as { documentId: string }).documentId);
        await importAgain();
      },
    );
    expect(steps).toBeGreaterThan(60);
  });

  it('repeat operations with the same IDs and content', async () => {
    browser.dropNextResponse(isPush);
    await expect(publisher.publish(localId)).rejects.toThrow();
    publisher = openPublisher();
    await publisher.publish(localId);
    const [first, second] = browser.requests.filter(isPush);
    expect(second?.body).toEqual(first?.body);
  });

  it('upload again if the unfinished document has disappeared from the server', async () => {
    browser.failNext(isComplete, 503);
    await expect(publisher.publish(localId)).rejects.toThrow();
    server.documents.clear();
    await expect(publisher.publish(localId)).rejects.toMatchObject({ code: 'document_unavailable' });
    expect((await local.getDocument(localId))?.publish).toMatchObject({ stage: 'uploading', sharedId: null });
    const outcome = await publisher.publish(localId);
    await expectPublished((outcome as { documentId: string }).documentId);
  });

  it('are not continued under another account', async () => {
    browser.failNext(isPush, 503);
    await expect(publisher.publish(localId)).rejects.toThrow();
    const requests = browser.requests.length;
    const bob = server.addUser('bob');
    browser.userId = bob.id;
    account = { user: bob, store: ProfileStore.account(db, bob) };
    publisher = openPublisher();
    await publisher.resumeInterrupted();
    expect(browser.requests).toHaveLength(requests);
    await expect(publisher.publish(localId)).rejects.toMatchObject({ code: 'wrong_account' });
    expect([...server.documents.values()].every((document) => document.ownerId === alice.id)).toBe(true);
  });
});

describe('cancelling', () => {
  it.each<[string, (request: FakeRequest) => boolean]>([
    ['upload', isUpload],
    ['marks', isPush],
  ])('during the %s returns to local editing; publishing again sends the edited marks', async (_name, matches) => {
    const held = browser.holdNext(matches, 'after');
    const running = publisher.publish(localId);
    await held.waiting;
    const cancelled = publisher.cancel(localId);
    held.release();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(await cancelled).toEqual({ status: 'cancelled' });
    expect(server.documents.size).toBe(0);
    expect(await db.outbox.count()).toBe(0);

    await commands.updateMark(localId, markId, { body: 'edited after cancelling' }, 2);
    const outcome = await publisher.publish(localId);
    expect(outcome.status).toBe('published');
    const { annotations } = server.state((outcome as { documentId: string }).documentId);
    expect(annotations.map((annotation) => annotation.body).sort()).toEqual(['edited after cancelling', 'second']);
  });

  it('from another tab stops a long upload at once', async () => {
    const upload = browser.holdNext(isUpload);
    const running = publisher.publish(localId);
    const stopped = expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await upload.waiting;
    const otherTab = openPublisher();
    expect(await otherTab.cancel(localId)).toEqual({ status: 'cancelled' });
    await stopped;
    expect((await local.getDocument(localId))?.publish).toBeNull();
    await commands.createMark(localId, note('editable again'));
  });

  it.each<[string, (waiting: Publisher) => Promise<unknown>]>([
    ['were asked to continue', (waiting) => waiting.publish(localId)],
    ['resume by themselves', (waiting) => waiting.resumeInterrupted()],
  ])('is final, however many tabs wait that %s', async (_, continueIn) => {
    const upload = browser.holdNext(isUpload);
    const stopped = expect(publisher.publish(localId)).rejects.toMatchObject({ name: 'AbortError' });
    await upload.waiting;
    const waiting = [openPublisher(), openPublisher()].map(continueIn);
    // Both have read the attempt and queue for the lock.
    await local.getDocument(localId);
    await local.getDocument(localId);
    await publisher.cancel(localId);
    await stopped;
    await Promise.all(waiting);
    expect((await local.getDocument(localId))?.publish).toBeNull();
    expect(server.documents.size).toBe(0);
  });

  it.each(['uploading', 'ingesting'] as const)('during %s can be interrupted anywhere and is completed later', async (stage) => {
    const interrupt = async (): Promise<void> => {
      browser.failNext(stage === 'uploading' ? isUpload : isPush, 503);
      await expect(openPublisher().publish(localId)).rejects.toThrow();
    };
    await interrupt();
    const steps = await closeAfterEveryStep(
      (mortal) => mortal.cancel(localId),
      async () => {
        await openPublisher().cancel(localId);
        expect((await local.getDocument(localId))?.publish).toBeNull();
        expect([server.documents.size, await db.outbox.count()]).toEqual([0, 0]);
        expect((await local.readReview(localId))?.marks).toHaveLength(2);
        await interrupt();
      },
    );
    expect(steps).toBeGreaterThan(10);
  });

  it('works without the server; what it left there is replaced by the next attempt', async () => {
    browser.dropNextResponse(isPush);
    await expect(publisher.publish(localId)).rejects.toThrow();
    browser.offline = true;
    expect(await publisher.cancel(localId)).toEqual({ status: 'cancelled' });
    expect(server.document([...server.documents.keys()][0]!).latestSequence).toBeGreaterThan(0);
    await commands.updateMark(localId, markId, { body: 'edited offline' }, 2);

    browser.offline = false;
    const outcome = await publisher.publish(localId);
    const { documentId } = outcome as { documentId: string };
    expect(browser.count(isDelete)).toBe(1);
    expect([...server.documents.keys()]).toEqual([documentId]);
    expect(server.state(documentId).annotations.map((annotation) => annotation.body).sort()).toEqual(['edited offline', 'second']);
    expect(server.document(documentId).changes).toHaveLength(4);
  });

  it('finishes instead if the server had already published the document', async () => {
    browser.dropNextResponse(isComplete);
    await expect(publisher.publish(localId)).rejects.toThrow();
    const outcome = await publisher.cancel(localId);
    expect(outcome.status).toBe('published');
    await expectPublished((outcome as { documentId: string }).documentId);
  });

  it('keeps the attempt when only the server knows whether publishing had finished', async () => {
    browser.dropNextResponse(isComplete);
    await expect(publisher.publish(localId)).rejects.toThrow();
    browser.offline = true;
    await expect(publisher.cancel(localId)).rejects.toMatchObject({ kind: 'network' });
    expect((await local.getDocument(localId))?.publish).toMatchObject({ stage: 'completing', cancelRequested: false });
    browser.offline = false;
    const outcome = await publisher.publish(localId);
    await expectPublished((outcome as { documentId: string }).documentId);
  });

  it('is remembered if the application is closed before it is done', async () => {
    browser.failNext(isPush, 503);
    await expect(publisher.publish(localId)).rejects.toThrow();
    const scope = local.scope(localId);
    await scope.transact(async () => {
      const { publish } = await scope.requireDocument();
      await scope.patchDocument({ publish: { ...publish!, cancelRequested: true } });
    });
    publisher = openPublisher();
    await publisher.resumeInterrupted();
    expect((await local.getDocument(localId))?.publish).toBeNull();
    expect(server.documents.size).toBe(0);
  });
});

describe('documents of any size', () => {
  it('can have no marks at all', async () => {
    const { id } = await local.importDocument({ file: new Blob(['%PDF-1.7 empty']), originalName: 'empty.pdf', pageCount: 1 });
    const outcome = await publisher.publish(id);
    expect(outcome.status).toBe('published');
    const { documentId } = outcome as { documentId: string };
    expect(browser.count(isPush)).toBe(0);
    expect(server.document(documentId)).toMatchObject({ latestSequence: 0, publishedAt: expect.any(String) });
    expect(await account!.store.readReview(documentId)).toMatchObject({ marks: [], document: { cursor: 0 } });
  });

  it('are sent in several batches that keep every mark ahead of its replies', async () => {
    const texts: string[] = [];
    for (let index = 0; index < 120; index += 1) {
      const id = await commands.createMark(localId, note(`mark ${index}`));
      texts.push(`mark ${index}`);
      if (index % 2 === 0) await commands.createReply(localId, id, `reply to ${index}`);
      if (index % 5 === 0) await commands.setResolved(localId, id, true, 1);
    }
    const before = (await local.readReview(localId))!.marks;
    const progress: number[] = [];
    publisher.subscribe(() => progress.push(publisher.getProgress(localId)?.totalOperations ?? 0));
    const { documentId } = (await publisher.publish(localId)) as { documentId: string };
    expect(Math.max(...progress)).toBe(4 + 120 + 60 + 24);

    const summary = (marks: typeof before) =>
      marks.map(({ number, body, resolved, replies }) => [number, body, resolved, replies.map((reply) => reply.body)]);
    const after = (await account!.store.readReview(documentId))!.marks;
    expect(summary(after)).toEqual(summary(before));
    expect(browser.count(isPush)).toBeGreaterThan(2);
    const opIds = server.document(documentId).changes.map((change) => change.opId);
    expect(new Set(opIds).size).toBe(4 + 120 + 60 + 24);
  });
});

it('explains which mark the server refused and allows correcting it', async () => {
  server.entityLimit = 2;
  await expect(publisher.publish(localId)).rejects.toMatchObject({ code: 'item_refused', retryable: false });
  expect((await local.getDocument(localId))?.publish?.error).toMatchObject({ code: 'item_refused', retryable: false });
  expect(await publisher.cancel(localId)).toEqual({ status: 'cancelled' });
  expect((await local.readReview(localId))?.marks).toHaveLength(2);
  server.entityLimit = 100;
  const outcome = await publisher.publish(localId);
  await expectPublished((outcome as { documentId: string }).documentId);
});

it('keeps the local document when the shared copy cannot be stored', async () => {
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
    if (this.name === 'files') throw new DOMException('full', 'QuotaExceededError');
    return put.apply(this, args);
  };
  try {
    await expect(publisher.publish(localId)).rejects.toMatchObject({ code: 'quota' });
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  expect((await local.readFileBytes(localId)).length).toBeGreaterThan(0);
  expect((await local.readReview(localId))?.marks).toHaveLength(2);
  const outcome = await publisher.publish(localId);
  await expectPublished((outcome as { documentId: string }).documentId);
});
