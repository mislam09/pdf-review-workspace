import type { ApiClient } from '../api/client';
import type { SessionDto } from '../api/contract';
import { ApiError } from '../api/errors';
import { rememberAccount, rememberedAccount } from '../storage/accountMeta';
import type { ReviewDb } from '../storage/db';
import { ProfileStore, type AccountContext, type RemovalOptions, type StoreEnvironment } from '../storage/profileStore';
import { LOCAL_PROFILE, type AccountUser } from '../storage/records';
import type { SessionState } from './sessionState';

export type SessionApi = Pick<
  ApiClient,
  'getSession' | 'login' | 'register' | 'logout' | 'expectUser' | 'onUnauthorized'
>;

/** The part of BroadcastChannel used to tell other tabs that the session changed. */
export interface SessionChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

export const SESSION_CHANNEL = 'prw-session';

export interface SessionStoreOptions {
  readonly db: ReviewDb;
  readonly api: SessionApi;
  readonly channel?: SessionChannel | null;
  /** Stops everything that writes to the account's rows, before they are deleted. */
  readonly quiesce?: () => Promise<void>;
  readonly environment?: StoreEnvironment;
}

export type SignOutResult =
  | { readonly signedOut: true }
  /** Nothing was changed; these changes exist only on this device. */
  | { readonly signedOut: false; readonly unsynchronized: number };

/**
 * The account in use. What the server says always wins; the remembered account only decides
 * whose cached documents are shown when the server says nothing.
 */
export class SessionStore {
  private readonly options: SessionStoreOptions;
  private readonly channel: SessionChannel | null;
  private readonly listeners = new Set<() => void>();
  private readonly stopListening: () => void;

  private current: SessionState = { status: 'unknown', user: null, limits: null, profileId: LOCAL_PROFILE };
  private context: AccountContext | null = null;
  private loading: Promise<SessionState> | null = null;
  /** Counts sign-ins and sign-outs in any tab: an answer from before the latest one is outdated. */
  private changes = 0;

  constructor(options: SessionStoreOptions) {
    this.options = options;
    this.channel = options.channel === undefined ? new BroadcastChannel(SESSION_CHANNEL) : options.channel;
    // The message says only that something changed; the cookie tells the server what it is now.
    if (this.channel) this.channel.onmessage = () => void this.reload();
    this.stopListening = options.api.onUnauthorized((error) => this.onUnauthorized(error));
  }

  get state(): SessionState {
    return this.current;
  }

  /**
   * The account whose documents are shown, also while its session is expired or the server is
   * out of reach. The object stays the same until another account takes over.
   */
  get account(): AccountContext | null {
    return this.context;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.stopListening();
    this.channel?.close();
    this.listeners.clear();
  }

  /** Asks the server who is signed in. Without an answer the remembered account is used offline. */
  load(): Promise<SessionState> {
    this.loading ??= this.fetchLatest().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  register(input: { readonly username: string; readonly displayName: string; readonly password: string }): Promise<SessionState> {
    return this.signIn(() => this.options.api.register(input));
  }

  login(input: { readonly username: string; readonly password: string }): Promise<SessionState> {
    return this.signIn(() => this.options.api.login(input));
  }

  /**
   * Signs out and deletes the account's documents from this device. Refuses while changes
   * exist only here, unless the user agreed to lose them. Needs the server, because only it
   * can end the session: the cookie is out of reach for scripts.
   */
  async logout(options: RemovalOptions = {}): Promise<SignOutResult> {
    const { context } = this;
    const unsynchronized = (await context?.store.unsynchronizedCount()) ?? 0;
    if (unsynchronized > 0 && !options.discardUnsynchronized) return { signedOut: false, unsynchronized };
    try {
      await this.options.quiesce?.();
      let endedHere = true;
      try {
        await this.options.api.logout();
      } catch (error) {
        // The session had ended already, or belongs to another account that signed in elsewhere.
        if (!(error instanceof ApiError) || !error.is(401)) throw error;
        endedHere = false;
      }
      this.changes += 1;
      const cleared = await context?.store.clearProfile(options);
      if (cleared?.removed === false) {
        // Edited in the moment between the first check and now, so it is not lost after all.
        this.update({ ...this.current, status: 'expired' });
      } else {
        this.useAccount(null);
        this.update({ ...this.current, status: 'anonymous', user: null, profileId: LOCAL_PROFILE });
      }
      this.announce();
      if (!endedHere) await this.reload();
      return cleared?.removed === false
        ? { signedOut: false, unsynchronized: cleared.unsynchronized }
        : { signedOut: true };
    } finally {
      // Whatever was paused can start again if the account is still signed in.
      this.notify();
    }
  }

  private async signIn(request: () => Promise<SessionDto>): Promise<SessionState> {
    const session = await request();
    this.changes += 1;
    const state = await this.adopt(session);
    this.announce();
    return state;
  }

  /** Asks again if somebody signed in or out while the question was on its way. */
  private async fetchLatest(): Promise<SessionState> {
    for (;;) {
      const before = this.changes;
      const state = await this.fetchSession(before);
      if (before === this.changes) return state;
    }
  }

  private async fetchSession(before: number): Promise<SessionState> {
    if (this.current.status === 'unknown') {
      // Cached documents can be shown at once; the answer may take a while on a bad connection.
      const user = await rememberedAccount(this.options.db);
      if (before !== this.changes) return this.current;
      this.useAccount(user);
      this.update({ ...this.current, user, profileId: this.profileId });
    }
    let session: SessionDto;
    try {
      session = await this.options.api.getSession();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (before !== this.changes) return this.current;
      const user = await rememberedAccount(this.options.db);
      this.useAccount(user);
      return this.update({ ...this.current, status: 'offline', user, profileId: this.profileId });
    }
    return before === this.changes ? this.adopt(session) : this.current;
  }

  private async adopt(session: SessionDto): Promise<SessionState> {
    const { db } = this.options;
    const { limits } = session;
    if (session.authenticated && session.user) {
      // Remembered first: only the remembered account may have rows added to its profile.
      await rememberAccount(db, session.user);
      this.useAccount(session.user);
      return this.update({ status: 'signed-in', user: session.user, limits, profileId: this.profileId });
    }
    const user = await rememberedAccount(db);
    this.useAccount(user);
    return this.update({ status: user ? 'expired' : 'anonymous', user, limits, profileId: this.profileId });
  }

  private get profileId() {
    return this.context?.store.profileId ?? LOCAL_PROFILE;
  }

  /** Makes requests and storage follow the account. Rows of the previous one stay untouched. */
  private useAccount(user: AccountUser | null): void {
    this.options.api.expectUser(user?.id ?? null);
    const unchanged = this.context?.user.id === user?.id && this.context?.user.displayName === user?.displayName;
    if (unchanged) return;
    const { db, environment } = this.options;
    this.context = user && { user, store: ProfileStore.account(db, user, environment) };
  }

  private onUnauthorized(error: ApiError): void {
    if (this.current.status !== 'signed-in') return;
    this.update({ ...this.current, status: 'expired' });
    // Somebody else signed in, so their documents have to be shown instead.
    if (error.code === 'account_changed') void this.reload();
  }

  /** Reads the session again although nothing was changed in this tab. */
  private async reload(): Promise<void> {
    this.changes += 1;
    try {
      await this.load();
    } catch (error) {
      console.error('The session could not be read again', error);
    }
  }

  private announce(): void {
    this.channel?.postMessage({ type: 'session-changed' });
  }

  private update(state: SessionState): SessionState {
    this.current = state;
    this.notify();
    return state;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
