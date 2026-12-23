import { liveQuery, type Subscription } from 'dexie';
import { ApiError, isAbortError } from '../api/errors';
import { StorageError } from '../storage/errors';
import type { AccountContext, ProfileStore } from '../storage/profileStore';
import { SyncEngine, type EngineState, type SyncApi } from './engine';
import type { LiveChannel } from './live';
import type { PageEnvironment, PageEvent } from './page';
import { hasSendable } from './outbox';
import type { SingleFlight } from './singleFlight';
import type { Clock } from './timing';

export const POLL_INTERVAL_MS = 30_000;

export interface SyncAccount extends AccountContext {
  /** Updates the list of shared documents from the server. */
  readonly refreshLibrary: (signal: AbortSignal) => Promise<void>;
}

export interface SyncManagerOptions {
  readonly api: SyncApi;
  readonly locks: SingleFlight;
  readonly clock: Clock;
  readonly live: LiveChannel;
  readonly page: PageEnvironment;
}

/** Everything that exists only while an account is active. */
interface ActiveAccount extends SyncAccount {
  readonly lifetime: AbortController;
  readonly engines: Map<string, SyncEngine>;
  /** Engines of documents that were removed meanwhile and are still winding down. */
  readonly retired: Set<Promise<void>>;
  readonly documents: Subscription;
  readonly stopListening: readonly (() => void)[];
}

/**
 * Runs one engine per downloaded shared document of the signed-in account and decides when
 * they should look for work: on start, after edits, on live notifications, when the network
 * or the tab comes back, and every 30 seconds while the tab is visible.
 */
export class SyncManager {
  private readonly options: SyncManagerOptions;
  private readonly listeners = new Set<() => void>();
  private account: ActiveAccount | null = null;
  private activeDocumentId: string | null = null;
  private cancelPoll: (() => void) | null = null;
  private libraryRefresh: Promise<void> | null = null;
  private libraryRefreshWanted = false;
  private libraryProblem: string | null = null;

  constructor(options: SyncManagerOptions) {
    this.options = options;
  }

  /** The browser's view of the connection; changes are announced to subscribers. */
  get online(): boolean {
    return this.options.page.isOnline();
  }

  /** Why the last attempt to refresh the document list failed, or null if it succeeded. */
  get libraryError(): string | null {
    return this.libraryProblem;
  }

  get activeStore(): ProfileStore | null {
    return this.account?.store ?? null;
  }

  /** Null when nothing is being synchronized for the document. The object changes with the state. */
  getState(documentId: string): EngineState | null {
    return this.account?.engines.get(documentId)?.state ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts synchronizing an account's documents, after stopping any previous account. */
  async activate(account: SyncAccount): Promise<void> {
    await this.deactivate();
    const { live, page } = this.options;
    const { store } = account;
    this.account = {
      ...account,
      lifetime: new AbortController(),
      engines: new Map(),
      retired: new Set(),
      // A live query also notices documents that another tab downloads or removes.
      documents: liveQuery(() => store.listSynchronized()).subscribe({
        next: (documents) => this.matchEngines(documents.map((document) => document.id)),
        error: (error: unknown) => console.error('The list of synchronized documents could not be read', error),
      }),
      stopListening: [
        store.onSharedEdit((documentId) => this.account?.engines.get(documentId)?.trigger()),
        page.subscribe((event) => this.onPageEvent(event)),
      ],
    };
    live.start({
      onChange: (documentId, sequence) => void this.onLiveChange(documentId, sequence),
      onAccessChange: (documentId) => {
        this.account?.engines.get(documentId)?.trigger({ refreshDocument: true });
        void this.refreshLibrary();
      },
      onConnected: () => this.resumeAll(),
      // Otherwise an idle document would go on saying "Up to date" until the next poll.
      onAttemptFailed: () => this.poll(),
    });
    void this.refreshLibrary();
    this.schedulePoll();
    this.notify();
  }

  /** Stops all requests. Once the promise resolves, nothing writes to the account's rows. */
  async deactivate(): Promise<void> {
    const { account } = this;
    if (!account) return;
    this.account = null;
    this.cancelPoll?.();
    this.cancelPoll = null;
    account.lifetime.abort();
    account.documents.unsubscribe();
    for (const stop of account.stopListening) stop();
    await Promise.all([
      this.options.live.stop(),
      this.libraryRefresh,
      ...account.retired,
      ...[...account.engines.values()].map((engine) => engine.stop()),
    ]);
    this.libraryProblem = null;
    this.notify();
  }

  /** The document on screen is polled; others follow the document list and live messages. */
  setActiveDocument(documentId: string | null): void {
    this.activeDocumentId = documentId;
    if (documentId !== null) this.account?.engines.get(documentId)?.trigger();
  }

  /** "Retry now": tries again immediately, for one document or for all of them. */
  retryNow(documentId?: string): void {
    if (!this.account) return;
    for (const [id, engine] of this.account.engines) {
      if (documentId === undefined || id === documentId) engine.retryNow();
    }
    this.options.live.reconnect();
    void this.refreshLibrary();
  }

  /**
   * Refreshes the document list. Resolves once a list that was requested after this call has
   * been stored. Never rejects: the outcome is in `libraryError`.
   */
  refreshLibrary(): Promise<void> {
    this.libraryRefreshWanted = true;
    this.libraryRefresh ??= this.loadLibrary().finally(() => {
      this.libraryRefresh = null;
    });
    return this.libraryRefresh;
  }

  private async loadLibrary(): Promise<void> {
    while (this.account && this.libraryRefreshWanted) {
      this.libraryRefreshWanted = false;
      await this.loadLibraryOnce(this.account);
    }
  }

  private async loadLibraryOnce(account: ActiveAccount): Promise<void> {
    try {
      await account.refreshLibrary(account.lifetime.signal);
      this.setLibraryProblem(null);
      for (const document of await account.store.listSynchronized()) {
        // Unsent changes can be left over from a tab that was closed right after an edit.
        const isBehind = document.serverSequence > document.cursor || (await hasSendable(account.store.scope(document.id)));
        if (isBehind) account.engines.get(document.id)?.trigger();
      }
    } catch (error) {
      if (isAbortError(error)) return;
      // The other documents cannot be reached either, so their last pull proves nothing any more.
      if (error instanceof ApiError && (error.kind === 'network' || error.status >= 500)) this.recheckAll();
      const expected = error instanceof ApiError || error instanceof StorageError;
      if (!expected) console.error('The document list could not be refreshed', error);
      this.setLibraryProblem(error instanceof Error ? error.message : 'The document list could not be refreshed.');
    }
  }

  private setLibraryProblem(problem: string | null): void {
    if (problem === this.libraryProblem) return;
    this.libraryProblem = problem;
    this.notify();
  }

  private matchEngines(documentIds: readonly string[]): void {
    const { account } = this;
    if (!account) return;
    const { api, clock, live, locks } = this.options;
    const wanted = new Set(documentIds);
    for (const [documentId, engine] of account.engines) {
      if (wanted.has(documentId)) continue;
      account.engines.delete(documentId);
      live.unwatch(documentId);
      const stopped = engine.stop().finally(() => account.retired.delete(stopped));
      account.retired.add(stopped);
    }
    for (const documentId of wanted) {
      if (account.engines.has(documentId)) continue;
      const engine = new SyncEngine({ scope: account.store.scope(documentId), userId: account.user.id, api, locks, clock });
      engine.subscribe(() => this.notify());
      account.engines.set(documentId, engine);
      live.watch(documentId);
      engine.trigger();
    }
    this.notify();
  }

  private async onLiveChange(documentId: string, sequence: number): Promise<void> {
    const engine = this.account?.engines.get(documentId);
    if (!engine) return;
    const document = await this.account?.store.getDocument(documentId);
    // A known sequence means that something outside the change feed changed, such as the title.
    engine.trigger({ refreshDocument: document != null && sequence <= document.cursor });
  }

  private onPageEvent(event: PageEvent): void {
    const engines = [...(this.account?.engines.values() ?? [])];
    switch (event) {
      case 'offline':
        for (const engine of engines) engine.connectionLost();
        this.notify();
        break;
      case 'online':
        for (const engine of engines) engine.connectionLost();
        this.retryNow();
        this.notify();
        break;
      case 'hidden':
        this.cancelPoll?.();
        this.cancelPoll = null;
        break;
      case 'visible':
      case 'focus':
        this.triggerAll();
        void this.refreshLibrary();
        this.schedulePoll();
        break;
    }
  }

  /** Lets every engine find out for itself whether the server can be reached. */
  private recheckAll(): void {
    for (const engine of this.account?.engines.values() ?? []) {
      engine.connectionLost();
      engine.trigger();
    }
  }

  /** The server answers again, so nothing has to wait for its next attempt. */
  private resumeAll(): void {
    for (const engine of this.account?.engines.values() ?? []) {
      const failure = engine.state.failure?.kind;
      if (failure === 'network' || failure === 'server') engine.retryNow();
      else engine.trigger();
    }
  }

  private triggerAll(): void {
    for (const engine of this.account?.engines.values() ?? []) engine.trigger();
  }

  private schedulePoll(): void {
    this.cancelPoll?.();
    this.cancelPoll = null;
    if (!this.account || !this.options.page.isVisible()) return;
    this.cancelPoll = this.options.clock.schedule(() => this.poll(), POLL_INTERVAL_MS);
  }

  private poll(): void {
    if (!this.account || !this.options.page.isVisible()) return;
    if (this.activeDocumentId !== null) this.account.engines.get(this.activeDocumentId)?.trigger();
    void this.refreshLibrary();
    this.schedulePoll();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
