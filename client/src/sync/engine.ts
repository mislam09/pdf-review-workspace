import type { ApiClient } from '../api/client';
import { ApiError, contractError } from '../api/errors';
import type { DocumentScope } from '../storage/documentScope';
import { StorageError, toStorageError } from '../storage/errors';
import { applyChanges, applySnapshot, serverFields, type SnapshotOptions } from './apply';
import { hasSendable } from './outbox';
import { pushOutbox } from './push';
import type { SingleFlight } from './singleFlight';
import { backoffDelay, type Clock } from './timing';

export type SyncApi = Pick<
  ApiClient,
  'confirmUser' | 'getDocument' | 'getSnapshot' | 'getChanges' | 'postOperations'
>;

export type SyncFailureKind =
  /** No connection to the server. */
  | 'network'
  /** The server answered but could not do its work. */
  | 'server'
  /** The server asked for fewer requests. */
  | 'busy'
  | 'contract'
  | 'storage'
  | 'signin'
  | 'revoked'
  | 'unexpected';

export interface SyncFailure {
  readonly kind: SyncFailureKind;
  readonly message: string;
}

export interface EngineState {
  /** 'waiting' has a retry scheduled; 'halted' needs the user before anything is sent again. */
  readonly phase: 'idle' | 'running' | 'waiting' | 'halted';
  /** True once a pull has succeeded after the most recent loss of connection. */
  readonly connected: boolean;
  readonly failure: SyncFailure | null;
  readonly nextRetryAt: number | null;
}

export const INITIAL_ENGINE_STATE: EngineState = {
  phase: 'idle',
  connected: false,
  failure: null,
  nextRetryAt: null,
};

const CHANGES_PER_PULL = 200;

export interface SyncEngineOptions {
  readonly scope: DocumentScope;
  readonly userId: string;
  readonly api: SyncApi;
  readonly locks: SingleFlight;
  readonly clock: Clock;
}

/** Stops a run for a reason that waiting cannot fix. */
class HaltError extends Error {
  constructor(readonly failure: SyncFailure) {
    super(failure.message);
    this.name = 'HaltError';
  }
}

const REVOKED: SyncFailure = {
  kind: 'revoked',
  message: 'The server no longer offers this document to your account.',
};

/**
 * Keeps one shared document in step with the server: sends the outbox, then pulls changes,
 * and repeats while there is something to do. Everything outside only asks it to run;
 * whether that was a timer, a live notification or a user does not change what it does.
 */
export class SyncEngine {
  private readonly options: SyncEngineOptions;
  private readonly lifetime = new AbortController();
  private readonly listeners = new Set<() => void>();

  private current = INITIAL_ENGINE_STATE;
  private failures = 0;
  private connectionLosses = 0;
  private wanted = false;
  private documentRefreshWanted = false;
  private looping = false;
  private run: Promise<void> = Promise.resolve();
  private cancelRetry: (() => void) | null = null;

  constructor(options: SyncEngineOptions) {
    this.options = options;
  }

  get state(): EngineState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Asks for a run soon. While a retry is scheduled the request waits for it. */
  trigger(request: { readonly refreshDocument?: boolean } = {}): void {
    if (request.refreshDocument) this.documentRefreshWanted = true;
    this.wanted = true;
    if (this.current.phase === 'waiting' || this.current.phase === 'halted') return;
    this.startLoop();
  }

  /** Runs now, whatever happened before: the user asked, or the connection is back. */
  retryNow(): void {
    this.failures = 0;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.wanted = true;
    // A fresh start should look like one. Automatic retries keep showing why they are needed.
    this.update({ failure: null, nextRetryAt: null });
    this.startLoop();
  }

  /** Forgets that the server was reachable, so that only a new pull counts as up to date. */
  connectionLost(): void {
    this.connectionLosses += 1;
    this.update({ connected: false });
  }

  /** Resolves when no run is in progress. */
  async settled(): Promise<void> {
    while (this.looping) await this.run;
  }

  /** Cancels requests and timers. Nothing is written after the returned promise resolves. */
  async stop(): Promise<void> {
    this.lifetime.abort();
    this.cancelRetry?.();
    this.cancelRetry = null;
    await this.settled();
    this.listeners.clear();
  }

  private startLoop(): void {
    if (this.looping || this.lifetime.signal.aborted) return;
    this.looping = true;
    this.run = this.loop();
  }

  private async loop(): Promise<void> {
    const { locks, scope } = this.options;
    const { signal } = this.lifetime;
    const lockName = `prw-sync:${scope.profileId}:${scope.documentId}`;
    try {
      while (this.wanted && !signal.aborted) {
        this.wanted = false;
        const lossesBefore = this.connectionLosses;
        this.update({ phase: 'running', nextRetryAt: null });
        await locks.run(lockName, signal, () => this.exchange(signal));
        this.failures = 0;
        this.update({ phase: 'idle', connected: lossesBefore === this.connectionLosses, failure: null });
      }
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    } finally {
      this.looping = false;
    }
  }

  private async exchange(signal: AbortSignal): Promise<void> {
    const { scope } = this.options;
    if (!(await scope.document())?.hasLocalCopy) return;
    try {
      if (this.documentRefreshWanted) await this.refreshDocument(signal);
      do {
        await this.push(signal);
        await this.pull(signal);
      } while (await hasSendable(scope));
    } catch (error) {
      if (error instanceof ApiError && error.is(404, 'document_unavailable')) await this.loseAccess(signal);
      throw error;
    }
  }

  private async push(signal: AbortSignal): Promise<void> {
    const { scope, api, userId, clock } = this.options;
    try {
      await pushOutbox({ scope, api, remoteId: scope.documentId, userId, clock, signal });
    } catch (error) {
      if (!(error instanceof ApiError) || !error.is(403)) throw error;
      // The role changed. As a viewer the outbox stays where it is, but pulling goes on.
      const role = await this.refreshDocument(signal);
      if (role !== 'viewer') throw error;
    }
  }

  private async pull(signal: AbortSignal): Promise<void> {
    const { scope, api } = this.options;
    let rebuilt = false;
    for (;;) {
      const cursor = (await scope.document())?.cursor;
      if (cursor === undefined) return;
      try {
        const response = await api.getChanges(scope.documentId, cursor, CHANGES_PER_PULL, { signal });
        signal.throwIfAborted();
        const outcome = await applyChanges(scope, response);
        if (outcome === null) return;
        const stuck = outcome.gap || (outcome.behind && outcome.cursor === cursor);
        if (stuck) {
          // A snapshot that leaves a gap again would make this loop endless.
          if (rebuilt) throw contractError();
          await this.rebuild(signal);
          rebuilt = true;
        } else if (!outcome.behind) {
          return;
        }
      } catch (error) {
        if (rebuilt || !(error instanceof ApiError) || !error.is(409, 'cursor_ahead')) throw error;
        await this.rebuild(signal, { serverRewound: true });
        rebuilt = true;
      }
    }
  }

  private async rebuild(signal: AbortSignal, options?: SnapshotOptions): Promise<void> {
    const { scope, api, userId } = this.options;
    const snapshot = await api.getSnapshot(scope.documentId, { signal, actingUserId: userId });
    signal.throwIfAborted();
    await applySnapshot(scope, snapshot, options);
  }

  private async refreshDocument(signal: AbortSignal): Promise<string> {
    const { scope, api, userId } = this.options;
    // Reset first: a notification during the request may be about something newer than its answer.
    this.documentRefreshWanted = false;
    const document = await api.getDocument(scope.documentId, { signal, actingUserId: userId }).catch((error: unknown) => {
      this.documentRefreshWanted = true;
      throw error;
    });
    signal.throwIfAborted();
    await scope.transact(async () => {
      const row = await scope.document();
      if (!row) return;
      const serverSequence = Math.max(row.serverSequence, document.latestSequence);
      await scope.patchDocument({ ...serverFields(document), serverSequence });
    });
    return document.role;
  }

  /**
   * The server hides documents from non-members, so the same answer appears when another tab
   * has signed in to a different account. Only the first case means that access was lost.
   */
  private async loseAccess(signal: AbortSignal): Promise<never> {
    const { scope, api, userId } = this.options;
    await api.confirmUser(userId, { signal });
    signal.throwIfAborted();
    await scope.transact(async () => {
      if (await scope.document()) await scope.patchDocument({ access: 'revoked' });
    });
    throw new HaltError(REVOKED);
  }

  private fail(error: unknown): void {
    if (error instanceof HaltError || (error instanceof ApiError && error.is(401))) {
      const failure = error instanceof HaltError ? error.failure : { kind: 'signin' as const, message: error.detail };
      this.update({ phase: 'halted', connected: false, failure, nextRetryAt: null });
      return;
    }
    const { clock } = this.options;
    this.failures += 1;
    const retryAfterMs = error instanceof ApiError ? error.retryAfterMs : null;
    const delay = backoffDelay(this.failures, clock.random(), retryAfterMs);
    this.update({
      phase: 'waiting',
      connected: false,
      failure: describeFailure(error),
      nextRetryAt: clock.now() + delay,
    });
    this.cancelRetry = clock.schedule(() => {
      this.cancelRetry = null;
      this.wanted = true;
      this.startLoop();
    }, delay);
  }

  private update(change: Partial<EngineState>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }
}

function describeFailure(cause: unknown): SyncFailure {
  const error = toStorageError(cause);
  if (error instanceof StorageError) return { kind: 'storage', message: error.message };
  if (error instanceof ApiError) {
    const kind = error.kind === 'http' ? (error.status === 429 ? 'busy' : 'server') : error.kind;
    return { kind, message: error.detail };
  }
  console.error('Synchronization stopped unexpectedly', error);
  return { kind: 'unexpected', message: 'Synchronization stopped unexpectedly. It will be tried again.' };
}
