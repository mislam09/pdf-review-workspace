import { onTestFinished } from 'vitest';
import type { SessionChannel } from '../../../src/auth/session';
import { OnlineServices } from '../../../src/auth/onlineServices';
import { ReviewCommands } from '../../../src/storage/reviewCommands';
import type { ReviewDb } from '../../../src/storage/db';
import type { ProfileStore } from '../../../src/storage/profileStore';
import type { LiveChannel, LiveListener } from '../../../src/sync/live';
import type { PageEnvironment, PageEvent } from '../../../src/sync/page';
import { inMemoryLocks, type SingleFlight } from '../../../src/sync/singleFlight';
import { deriveStatus, type SyncStatus } from '../../../src/sync/status';
import type { FakeBrowser } from './fakeBrowser';
import type { FakeServer } from './fakeServer';
import { TestClock } from './testClock';

/** Page events under the control of the test. */
export class FakePage implements PageEnvironment {
  online = true;
  visible = true;
  private readonly listeners = new Set<(event: PageEvent) => void>();

  isOnline(): boolean {
    return this.online;
  }

  isVisible(): boolean {
    return this.visible;
  }

  subscribe(listener: (event: PageEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: PageEvent): void {
    if (event === 'online' || event === 'offline') this.online = event === 'online';
    if (event === 'visible' || event === 'hidden') this.visible = event === 'visible';
    for (const listener of this.listeners) listener(event);
  }
}

/** Delivers the server's notifications, unless the test runs without a live connection. */
export class FakeLive implements LiveChannel {
  readonly watched = new Set<string>();
  private disconnect: (() => void) | null = null;
  private listener: LiveListener | null = null;

  constructor(
    private readonly server: FakeServer,
    private readonly available: boolean,
  ) {}

  start(listener: LiveListener): void {
    if (!this.available) return;
    this.disconnect = this.server.onHubMessage((message) => {
      if (message.type === 'access') listener.onAccessChange(message.documentId);
      else if (this.watched.has(message.documentId)) listener.onChange(message.documentId, message.sequence);
    });
    this.listener = listener;
    listener.onConnected();
  }

  /** An attempt to restore the connection ends. */
  attempt(outcome: 'connected' | 'failed'): void {
    if (outcome === 'connected') this.listener?.onConnected();
    else this.listener?.onAttemptFailed();
  }

  async stop(): Promise<void> {
    this.listener = null;
    this.disconnect?.();
    this.watched.clear();
  }

  watch(documentId: string): void {
    this.watched.add(documentId);
  }

  unwatch(documentId: string): void {
    this.watched.delete(documentId);
  }

  reconnect(): void {}
}

/** What tabs of one browser share: the database, the cookie, locks and broadcast messages. */
export class SharedByTabs {
  readonly locks: SingleFlight = inMemoryLocks();
  private readonly channels = new Set<SessionChannel>();

  constructor(
    readonly db: ReviewDb,
    readonly browser: FakeBrowser,
  ) {}

  openChannel(): SessionChannel {
    const { channels } = this;
    const channel: SessionChannel = {
      onmessage: null,
      postMessage(message) {
        for (const other of channels) if (other !== channel) other.onmessage?.({ data: message } as MessageEvent);
      },
      close: () => void channels.delete(channel),
    };
    channels.add(channel);
    return channel;
  }
}

/** The complete online application without its user interface. */
export class Tab {
  readonly page = new FakePage();
  readonly clock = new TestClock();
  readonly live: FakeLive;
  readonly services: OnlineServices;

  constructor(
    readonly shared: SharedByTabs,
    options: { readonly live?: boolean } = {},
  ) {
    const { browser, db, locks } = shared;
    this.live = new FakeLive(browser.server, options.live ?? false);
    this.services = new OnlineServices(db, {
      api: { baseUrl: '/', fetch: browser.fetch },
      live: this.live,
      page: this.page,
      clock: this.clock,
      channel: shared.openChannel(),
      locks,
    });
    onTestFinished(() => this.services.stop());
  }

  get store(): ProfileStore {
    const { account } = this.services.session;
    if (!account) throw new Error('No account is in use');
    return account.store;
  }

  get commands(): ReviewCommands {
    return new ReviewCommands(this.store);
  }

  async review(documentId: string) {
    const review = await this.store.readReview(documentId);
    if (!review) throw new Error('The document has no local copy');
    return review;
  }

  async texts(documentId: string): Promise<string[]> {
    return (await this.review(documentId)).marks.map((mark) => mark.body);
  }

  /** The status exactly as a user interface would derive it. */
  async status(documentId: string): Promise<SyncStatus> {
    const { document, counts } = await this.review(documentId);
    const { session, sync } = this.services;
    return deriveStatus({ document, counts, engine: sync.getState(documentId), session: session.state.status, online: sync.online });
  }
}
