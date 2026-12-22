import { ApiClient, type ApiClientOptions } from '../api/client';
import type { ReviewDb } from '../storage/db';
import { StorageError } from '../storage/errors';
import { ProfileStore, type StoreEnvironment } from '../storage/profileStore';
import { SignalRChannel, type LiveChannel } from '../sync/live';
import { SyncManager } from '../sync/manager';
import { browserPage, type PageEnvironment } from '../sync/page';
import { Publisher } from '../sync/publish';
import { defaultSingleFlight, type SingleFlight } from '../sync/singleFlight';
import { backoffDelay, systemClock, type Clock } from '../sync/timing';
import { SessionStore, type SessionChannel } from './session';
import { SharedLibrary } from './sharedLibrary';

/** Replacements for browser facilities, used by tests. */
export interface OnlineServicesOptions {
  readonly api?: ApiClientOptions;
  readonly live?: LiveChannel;
  readonly page?: PageEnvironment;
  readonly locks?: SingleFlight;
  readonly clock?: Clock;
  readonly channel?: SessionChannel | null;
  readonly environment?: StoreEnvironment;
}

/**
 * Everything that talks to the server, wired together. The local edition never loads this
 * module: the UI imports it dynamically behind `if (!__LOCAL_EDITION__)`, and nothing under
 * storage/ depends on it.
 */
export class OnlineServices {
  readonly api: ApiClient;
  readonly session: SessionStore;
  readonly library: SharedLibrary;
  readonly sync: SyncManager;
  readonly publisher: Publisher;

  private readonly clock: Clock;
  private readonly stopListening: readonly (() => void)[];
  private transition: Promise<void> = Promise.resolve();
  private failedLoads = 0;
  private cancelReload: (() => void) | null = null;
  private stopped = false;

  constructor(db: ReviewDb, options: OnlineServicesOptions = {}) {
    const { clock = systemClock, locks = defaultSingleFlight(), page = browserPage(), environment, channel } = options;
    this.clock = clock;
    this.api = new ApiClient(options.api);
    this.library = new SharedLibrary(this.api);
    this.sync = new SyncManager({ api: this.api, live: options.live ?? new SignalRChannel(), locks, clock, page });
    this.session = new SessionStore({
      db,
      api: this.api,
      channel,
      environment,
      quiesce: async () => {
        await this.publisher.pause();
        await this.sync.deactivate();
      },
    });
    this.publisher = new Publisher({
      local: ProfileStore.local(db, environment),
      account: () => (this.session.state.status === 'signed-in' ? this.session.account : null),
      api: this.api,
      locks,
      clock,
    });
    this.stopListening = [
      this.session.subscribe(() => this.followSession()),
      page.subscribe((event) => {
        if (event === 'online' || event === 'visible' || event === 'focus') this.checkSession();
        if (event === 'online') this.resumePublishing();
      }),
    ];
  }

  /** Finds out who is signed in and starts synchronizing. Works offline as well. */
  async start(): Promise<void> {
    await this.session.load();
    await this.transition;
  }

  /** "Retry now" for one document, or for everything. */
  async retryNow(documentId?: string): Promise<void> {
    if (this.session.state.status !== 'signed-in') await this.session.load();
    await this.transition;
    this.sync.retryNow(documentId);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const stop of this.stopListening) stop();
    this.cancelReload?.();
    this.session.close();
    await this.transition;
    await this.publisher.pause();
    await this.sync.deactivate();
  }

  /** Session changes are handled one after another; each step acts on the latest state. */
  private followSession(): void {
    this.scheduleReload();
    this.transition = this.transition
      .then(() => this.matchSession())
      .catch((error: unknown) => console.error('Synchronization could not follow the session', error));
  }

  private async matchSession(): Promise<void> {
    if (this.stopped) return;
    const { state, account } = this.session;
    if (state.status !== 'signed-in' || !account) {
      await this.sync.deactivate();
    } else if (this.sync.activeStore !== account.store) {
      const refreshLibrary = (signal: AbortSignal) => this.refreshLibrary(account.store, signal);
      await this.sync.activate({ ...account, refreshLibrary });
      this.resumePublishing();
    }
  }

  private async refreshLibrary(store: ProfileStore, signal: AbortSignal): Promise<void> {
    try {
      await this.library.refresh(store, { signal });
    } catch (error) {
      // This browser remembers another account than the one in use here. The server knows which is right.
      if (error instanceof StorageError && error.code === 'wrong_profile') this.reloadSession();
      throw error;
    }
  }

  private resumePublishing(): void {
    this.publisher
      .resumeInterrupted()
      .catch((error: unknown) => console.error('Interrupted publications could not be read', error));
  }

  private reloadSession(): void {
    this.session.load().catch((error: unknown) => console.error('The session could not be read', error));
  }

  /** After waking up, a session that was unknown or expired may be fine again. */
  private checkSession(): void {
    const { status } = this.session.state;
    if (status === 'offline' || status === 'expired') this.reloadSession();
  }

  /** While the server cannot be reached at all, no engine exists that would keep trying. */
  private scheduleReload(): void {
    this.cancelReload?.();
    this.cancelReload = null;
    if (this.session.state.status !== 'offline' || this.stopped) {
      this.failedLoads = 0;
      return;
    }
    this.failedLoads += 1;
    this.cancelReload = this.clock.schedule(
      () => this.reloadSession(),
      backoffDelay(this.failedLoads, this.clock.random()),
    );
  }
}
