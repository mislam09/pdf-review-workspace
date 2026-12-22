// Dexie looks for IndexedDB while it is being loaded, so this import has to stay first.
import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { ApiClient } from '../client/src/api/client';
import { SharedLibrary } from '../client/src/auth/sharedLibrary';
import type { Annotation, Reply } from '../client/src/domain/model';
import { rememberAccount } from '../client/src/storage/accountMeta';
import { openReviewDb, type ReviewDb } from '../client/src/storage/db';
import { timeOrderedIds } from '../client/src/storage/ids';
import { ProfileStore, type ReviewState } from '../client/src/storage/profileStore';
import { toAnnotation, toReply } from '../client/src/storage/records';
import { ReviewCommands } from '../client/src/storage/reviewCommands';
import { SyncEngine } from '../client/src/sync/engine';
import { inMemoryLocks } from '../client/src/sync/singleFlight';
import { systemClock } from '../client/src/sync/timing';
import { Connection } from './connection';

/** Everything people see of a document except the PDF: what a "full state" consists of. */
export interface CanonicalState {
  readonly annotations: readonly Annotation[];
  readonly replies: readonly Reply[];
}

// IDs decide the order of marks made at the same moment. Counting instead of reading the clock
// keeps that order, and with it the workload, the same in every run.
let ticks = Date.parse('2026-01-01T00:00:00.000Z');
const newId = timeOrderedIds(() => (ticks += 1));

/**
 * One person with one browser. Storage, commands, synchronization and serialization are the
 * client's own modules; only IndexedDB (in memory) and the cookie jar are replacements.
 */
export class Participant {
  readonly commands: ReviewCommands;
  readonly library: SharedLibrary;
  private readonly engines = new Map<string, SyncEngine>();

  private constructor(
    readonly api: ApiClient,
    readonly connection: Connection,
    readonly store: ProfileStore,
    private readonly db: ReviewDb,
    private readonly userId: string,
  ) {
    this.commands = new ReviewCommands(store);
    this.library = new SharedLibrary(api);
  }

  static async register(origin: string, username: string, displayName: string): Promise<Participant> {
    const connection = new Connection(origin);
    const api = new ApiClient({ baseUrl: '/', fetch: connection.fetch });
    const { user } = await api.register({ username, displayName, password: randomUUID() });
    if (!user) throw new Error('The server did not sign in the new account.');
    const db = await openReviewDb(`benchmark-${username}`);
    await rememberAccount(db, user);
    const environment = { now: () => new Date().toISOString(), newId };
    return new Participant(api, connection, ProfileStore.account(db, user, environment), db, user.id);
  }

  /** Downloads a document and gets ready to work on it. */
  async open(documentId: string): Promise<void> {
    await this.library.download(this.store, documentId);
    const { api, store, userId } = this;
    const scope = store.scope(documentId);
    this.engines.set(documentId, new SyncEngine({ scope, userId, api, locks: inMemoryLocks(), clock: systemClock }));
  }

  /** Sends what is waiting and fetches what is new. Returns false if the network got in the way. */
  async trySynchronize(documentId: string): Promise<boolean> {
    const engine = this.engine(documentId);
    engine.retryNow();
    await engine.settled();
    const { failure } = engine.state;
    if (failure && failure.kind !== 'network') throw new Error(failure.message);
    return failure === null;
  }

  async synchronize(documentId: string): Promise<void> {
    if (!(await this.trySynchronize(documentId))) throw new Error('The server could not be reached.');
  }

  async review(documentId: string): Promise<ReviewState> {
    const review = await this.store.readReview(documentId);
    if (!review) throw new Error('The document is not on this device.');
    return review;
  }

  /** The acknowledged server state as stored on this device, without edits that are still waiting. */
  async canonicalState(documentId: string): Promise<CanonicalState> {
    const scope = this.store.scope(documentId);
    return {
      annotations: (await scope.annotations()).map(toAnnotation),
      replies: (await scope.replies()).map(toReply),
    };
  }

  /** Cancels timers that would keep the process alive. */
  async close(): Promise<void> {
    await Promise.all(Array.from(this.engines.values(), (engine) => engine.stop()));
    this.db.close();
  }

  private engine(documentId: string): SyncEngine {
    const engine = this.engines.get(documentId);
    if (!engine) throw new Error('The document is not open.');
    return engine;
  }
}
