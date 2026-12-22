import { onTestFinished } from 'vitest';
import { ApiClient } from '../../../src/api/client';
import { SharedLibrary } from '../../../src/auth/sharedLibrary';
import { rememberAccount } from '../../../src/storage/accountMeta';
import type { ReviewDb } from '../../../src/storage/db';
import { ProfileStore, type StoreEnvironment } from '../../../src/storage/profileStore';
import { toAnnotation, toReply } from '../../../src/storage/records';
import { ReviewCommands, type NewMark } from '../../../src/storage/reviewCommands';
import { SyncEngine } from '../../../src/sync/engine';
import type { AttentionItem, VisibleMark } from '../../../src/sync/project';
import { inMemoryLocks, type SingleFlight } from '../../../src/sync/singleFlight';
import { FakeBrowser } from './fakeBrowser';
import type { FakeServer, ServerUser } from './fakeServer';
import { note, openTestDb } from './fixtures';
import { TestClock } from './testClock';

/** What a tab may have for itself instead of sharing it with the first one. */
export interface OwnFacilities {
  readonly db?: ReviewDb;
  readonly fetch?: typeof fetch;
  readonly locks?: SingleFlight;
}

/** A browser of one user with one shared document, driven without timers or page events. */
export class Device {
  readonly store: ProfileStore;
  readonly commands: ReviewCommands;
  readonly api: ApiClient;
  engine: SyncEngine;

  private constructor(
    readonly db: ReviewDb,
    readonly user: ServerUser,
    readonly browser: FakeBrowser,
    readonly documentId: string,
    readonly clock: TestClock,
    readonly locks: SingleFlight,
    readonly environment?: StoreEnvironment,
    fetcher: typeof fetch = browser.fetch,
  ) {
    this.store = ProfileStore.account(db, user, environment);
    this.commands = new ReviewCommands(this.store);
    this.api = new ApiClient({ baseUrl: '/', fetch: fetcher });
    this.api.expectUser(user.id);
    this.engine = this.newEngine();
  }

  static async open(
    server: FakeServer,
    user: ServerUser,
    documentId: string,
    environment?: StoreEnvironment,
  ): Promise<Device> {
    const db = await openTestDb();
    await rememberAccount(db, user);
    const browser = new FakeBrowser(server, user);
    const device = new Device(db, user, browser, documentId, new TestClock(), inMemoryLocks(), environment);
    await new SharedLibrary(device.api).download(device.store, documentId);
    onTestFinished(() => device.engine.stop());
    return device;
  }

  /** Another tab: its own objects over the same database, cookie and lock manager. */
  secondTab({ db = this.db, fetch, locks = this.locks }: OwnFacilities = {}): Device {
    const tab = new Device(db, this.user, this.browser, this.documentId, this.clock, locks, this.environment, fetch);
    onTestFinished(() => tab.engine.stop());
    return tab;
  }

  private newEngine(): SyncEngine {
    const { api, locks, clock, user, documentId } = this;
    return new SyncEngine({ scope: this.store.scope(documentId), userId: user.id, api, locks, clock });
  }

  /** Like closing and reopening the application: only what is in the database survives. */
  async restart(): Promise<void> {
    await this.engine.stop();
    this.engine = this.newEngine();
  }

  async sync(): Promise<void> {
    this.engine.retryNow();
    await this.engine.settled();
  }

  async review() {
    const review = await this.store.readReview(this.documentId);
    if (!review) throw new Error('The document has no local copy');
    return review;
  }

  async marks(): Promise<readonly VisibleMark[]> {
    return (await this.review()).marks;
  }

  async mark(id: string): Promise<VisibleMark> {
    const mark = (await this.marks()).find((candidate) => candidate.id === id);
    if (!mark) throw new Error(`Mark ${id} is not visible`);
    return mark;
  }

  async attention(): Promise<readonly AttentionItem[]> {
    return (await this.review()).attention;
  }

  operations() {
    return this.store.scope(this.documentId).operations();
  }

  /** Canonical rows in the same form as FakeServer.state(). */
  async canonical() {
    const scope = this.store.scope(this.documentId);
    const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
    return {
      annotations: (await scope.annotations()).map(toAnnotation).sort(byId),
      replies: (await scope.replies()).map(toReply).sort(byId),
    };
  }

  createNote(body: string, overrides: Partial<Pick<NewMark, 'pageIndex' | 'color'>> = {}): Promise<string> {
    return this.commands.createMark(this.documentId, note(body, overrides));
  }

  /** Edits the text as currently shown on this device. */
  async edit(id: string, body: string): Promise<void> {
    await this.commands.updateMark(this.documentId, id, { body }, (await this.mark(id)).revision);
  }

  async resolve(id: string, resolved = true): Promise<void> {
    await this.commands.setResolved(this.documentId, id, resolved, (await this.mark(id)).revision);
  }

  async remove(id: string): Promise<void> {
    await this.commands.deleteMark(this.documentId, id, (await this.mark(id)).revision);
  }

  reply(id: string, body: string): Promise<string> {
    return this.commands.createReply(this.documentId, id, body);
  }
}
