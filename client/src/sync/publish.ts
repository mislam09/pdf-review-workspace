import { liveQuery } from 'dexie';
import type { ApiClient } from '../api/client';
import { ApiError, isAbortError } from '../api/errors';
import { requireRememberedProfile } from '../storage/accountMeta';
import type { DocumentScope } from '../storage/documentScope';
import { StorageError } from '../storage/errors';
import type { AccountContext, ProfileStore } from '../storage/profileStore';
import { toAnnotation, toReply, type DocumentRecord, type PublishFailure, type PublishRecord } from '../storage/records';
import { storeSharedCopy } from './apply';
import { planPublication } from './outboxPlan';
import { isBlocked } from './project';
import { pushOutbox } from './push';
import type { SingleFlight } from './singleFlight';
import type { Clock } from './timing';

export type PublishApi = Pick<
  ApiClient,
  | 'createDocument'
  | 'renameDocument'
  | 'listDocuments'
  | 'deleteDocument'
  | 'completePublish'
  | 'getSnapshot'
  | 'postOperations'
>;

export interface PublishProgress {
  readonly step: 'uploading' | 'ingesting' | 'completing' | 'cancelling';
  /** Bytes of the request sent so far; null when the browser does not report them. */
  readonly sentBytes: number | null;
  readonly totalBytes: number | null;
  /** Marks, resolved states and replies the server has accepted. */
  readonly acceptedOperations: number;
  readonly totalOperations: number;
}

export type PublishOutcome =
  /** The local document has become this shared one; its old ID no longer exists. */
  | { readonly status: 'published'; readonly documentId: string }
  | { readonly status: 'cancelled' };

export class PublishError extends Error implements PublishFailure {
  constructor(
    readonly code: 'signed_out' | 'wrong_account' | 'already_published' | 'item_refused' | 'not_local' | 'superseded',
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

export interface PublisherOptions {
  readonly local: ProfileStore;
  /** The signed-in account, or null while signed out. */
  readonly account: () => AccountContext | null;
  readonly api: PublishApi;
  readonly locks: SingleFlight;
  readonly clock: Clock;
}

interface Run {
  readonly controller: AbortController;
  readonly outcome: Promise<PublishOutcome>;
}

const INITIAL_PROGRESS: PublishProgress = {
  step: 'uploading',
  sentBytes: null,
  totalBytes: null,
  acceptedOperations: 0,
  totalOperations: 0,
};

/**
 * Turns a local document into a shared one. Each step is recorded in the document's row
 * before it starts, and the marks are sent as operations with fixed IDs, so an attempt can
 * be interrupted anywhere, even by closing the browser, and continued without uploading
 * twice or creating duplicates. The local document stays intact until the very last step.
 */
export class Publisher {
  private readonly options: PublisherOptions;
  private readonly runs = new Map<string, Run>();
  private readonly progress = new Map<string, PublishProgress>();
  private readonly listeners = new Set<() => void>();

  constructor(options: PublisherOptions) {
    this.options = options;
  }

  /** Progress of a run in this tab, or null. The attempt itself is in `document.publish`. */
  getProgress(documentId: string): PublishProgress | null {
    return this.progress.get(documentId) ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Starts publishing, or continues an attempt that was interrupted. A failure rejects and
   * is also kept in `document.publish.error`, from where the user can resume or cancel. The
   * promise rejects with an AbortError if the run is cancelled or paused.
   */
  publish(documentId: string): Promise<PublishOutcome> {
    return this.start(documentId, async () => (await this.options.local.getDocument(documentId))?.publish?.attemptId ?? null);
  }

  /**
   * Abandons the attempt and returns the document to local editing. If the server had
   * already finished publishing, the document becomes shared instead, which the outcome says.
   */
  async cancel(documentId: string): Promise<PublishOutcome> {
    const { local, locks } = this.options;
    const scope = local.scope(documentId);
    await scope.transact(async () => {
      const document = await scope.document();
      if (document?.publish) await scope.patchDocument({ publish: { ...document.publish, cancelRequested: true } });
    });
    this.runs.get(documentId)?.controller.abort();
    const { signal } = new AbortController();
    try {
      return await locks.run(lockName(documentId), signal, () => this.advance(documentId, signal));
    } finally {
      this.report(documentId, null);
    }
  }

  /** Continues interrupted attempts of the signed-in account that need no decision from the user. */
  async resumeInterrupted(): Promise<void> {
    const account = this.options.account();
    if (!account) return;
    for (const { document } of await this.options.local.listDocuments()) {
      const { publish } = document;
      if (publish?.ownerUserId !== account.user.id || publish.error?.retryable === false) continue;
      // The failure is recorded with the attempt, where the UI shows it.
      await this.start(document.id, async () => publish.attemptId).catch(() => undefined);
    }
  }

  /** Stops runs in this tab without giving up their attempts. */
  async pause(): Promise<void> {
    const runs = [...this.runs.values()];
    for (const { controller } of runs) controller.abort();
    await Promise.allSettled(runs.map((run) => run.outcome));
  }

  /** `findAttempt` reads which attempt is to be continued; null means that a new one may start. */
  private start(documentId: string, findAttempt: () => Promise<string | null>): Promise<PublishOutcome> {
    const running = this.runs.get(documentId);
    if (running) return running.outcome;
    const controller = new AbortController();
    const outcome = this.run(documentId, findAttempt, controller.signal).finally(() => {
      this.runs.delete(documentId);
      this.report(documentId, null);
    });
    this.runs.set(documentId, { controller, outcome });
    this.report(documentId, INITIAL_PROGRESS);
    return outcome;
  }

  private async run(
    documentId: string,
    findAttempt: () => Promise<string | null>,
    signal: AbortSignal,
  ): Promise<PublishOutcome> {
    // Read before waiting for the lock: by the time it is free, another tab may have cancelled.
    const attemptId = await findAttempt();
    return this.options.locks.run(lockName(documentId), signal, async () => {
      await this.begin(documentId, attemptId);
      return this.advance(documentId, signal);
    });
  }

  /**
   * Freezes the document's current marks into operations, unless an attempt exists already.
   * If `attemptId` was cancelled while this tab waited for the lock, nothing starts again.
   */
  private async begin(documentId: string, attemptId: string | null): Promise<void> {
    const { local } = this.options;
    const owner = this.requireAccount();
    const scope = local.scope(documentId);
    await scope.transact(async () => {
      const document = await scope.document();
      // Another tab may have finished while this one waited; advance() finds out what became of it.
      if (!document) return;
      if (document.mode !== 'local') {
        throw new PublishError('not_local', 'This document is already shared.', false);
      }
      if (document.publish) {
        await scope.patchDocument({ publish: { ...document.publish, error: null } });
        return;
      }
      if (attemptId !== null) return;
      const { environment } = local;
      await this.freeze(scope, {
        attemptId: environment.newId(),
        ownerUserId: owner.user.id,
        sharedId: null,
        stage: 'uploading',
        startedAt: environment.now(),
        error: null,
        cancelRequested: false,
      });
    });
  }

  /** Must run inside the scope's transaction. */
  private async freeze(scope: DocumentScope, publish: PublishRecord): Promise<void> {
    const annotations = (await scope.annotations()).map(toAnnotation);
    const replies = (await scope.replies()).map(toReply);
    const stamp = this.options.local.stamp(scope.documentId);
    await scope.clearOutbox();
    await scope.addOperations(planPublication(annotations, replies, publish.attemptId, stamp));
    await scope.patchDocument({ publish });
  }

  /** Works through the remaining steps of the recorded attempt. */
  private async advance(documentId: string, signal: AbortSignal): Promise<PublishOutcome> {
    const scope = this.options.local.scope(documentId);
    try {
      for (;;) {
        const document = await scope.document();
        const attempt = document?.publish;
        if (!document || !attempt) return await this.outcomeOfFinished(documentId, document);
        if (attempt.cancelRequested) return await this.abandon(scope, attempt, signal);
        signal.throwIfAborted();
        this.requireOwner(attempt);
        switch (attempt.stage) {
          case 'uploading':
            await this.untilCancelled(scope, signal, (stage) => this.upload(scope, document, attempt, stage));
            break;
          case 'ingesting':
            await this.untilCancelled(scope, signal, (stage) => this.ingest(scope, attempt, stage));
            break;
          case 'completing':
            return await this.untilCancelled(scope, signal, (stage) => this.complete(scope, attempt, stage));
        }
      }
    } catch (error) {
      await this.recordFailure(scope, error);
      throw error;
    }
  }

  /** Cancelling in another tab only leaves a note in the document's row; this is who reads it. */
  private async untilCancelled<T>(
    scope: DocumentScope,
    signal: AbortSignal,
    stage: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const cancelled = new AbortController();
    const watch = liveQuery(() => scope.document()).subscribe({
      next: (document) => {
        if (document?.publish?.cancelRequested) cancelled.abort();
      },
      error: (error: unknown) => console.error('Cancelling from another tab will not be noticed', error),
    });
    try {
      return await stage(AbortSignal.any([signal, cancelled.signal]));
    } finally {
      watch.unsubscribe();
    }
  }

  private async upload(
    scope: DocumentScope,
    document: DocumentRecord,
    attempt: PublishRecord,
    signal: AbortSignal,
  ): Promise<void> {
    const { api } = this.options;
    const options = { signal, actingUserId: attempt.ownerUserId };
    const file = await scope.file();
    if (!file) throw new StorageError('not_found');
    const { id: publishKey, title, originalName, sha256 } = document;
    const send = () =>
      api.createDocument(
        { publishKey, title, originalName, sha256, file },
        {
          ...options,
          onProgress: ({ sentBytes, totalBytes }) =>
            this.report(document.id, { ...INITIAL_PROGRESS, sentBytes, totalBytes }),
        },
      );

    this.report(document.id, INITIAL_PROGRESS);
    let shared = await send();
    if (shared.publishedAt !== null) {
      throw new PublishError(
        'already_published',
        'The server already has a published document made from this one. Open it from the list of shared documents.',
        false,
      );
    }
    if (shared.latestSequence > 0) {
      // Left over from a cancelled attempt whose marks may differ from the current ones. None
      // of this attempt's operations has been sent yet, so nothing of ours is lost.
      await api.deleteDocument(shared.id, { ...options, onlyIfUnpublished: true });
      shared = await send();
    } else if (shared.title !== title) {
      await api.renameDocument(shared.id, title, options);
    }
    await this.patchAttempt(scope, attempt, { stage: 'ingesting', sharedId: shared.id, error: null });
  }

  private async ingest(scope: DocumentScope, attempt: PublishRecord, signal: AbortSignal): Promise<void> {
    const { api, clock } = this.options;
    const { sharedId } = attempt;
    if (sharedId === null) throw new Error('An attempt cannot send marks before its upload is confirmed');
    const operations = await scope.operations();
    let acceptedOperations = operations.filter((operation) => operation.state === 'acked').length;
    const report = (): void =>
      this.report(scope.documentId, {
        ...INITIAL_PROGRESS,
        step: 'ingesting',
        acceptedOperations,
        totalOperations: operations.length,
      });
    report();
    try {
      await pushOutbox({
        scope,
        api,
        remoteId: sharedId,
        userId: attempt.ownerUserId,
        clock,
        signal,
        onBatch: (count) => {
          acceptedOperations += count;
          report();
        },
      });
    } catch (error) {
      if (isUnavailable(error)) await this.restart(scope, attempt);
      throw error;
    }
    const refused = (await scope.operations()).find(isBlocked);
    if (refused) {
      throw new PublishError(
        'item_refused',
        `The server did not accept one of the marks: ${refused.message ?? 'no reason was given.'} Cancel publishing, change the mark and publish again.`,
        false,
      );
    }
    await this.patchAttempt(scope, attempt, { stage: 'completing', error: null });
  }

  private async complete(scope: DocumentScope, attempt: PublishRecord, signal: AbortSignal): Promise<PublishOutcome> {
    const { api } = this.options;
    const { store: account } = this.requireOwner(attempt);
    const { sharedId, ownerUserId } = attempt;
    if (sharedId === null) throw new Error('An attempt cannot finish before its upload is confirmed');
    this.report(scope.documentId, { ...INITIAL_PROGRESS, step: 'completing' });
    try {
      await api.completePublish(sharedId, { signal, actingUserId: ownerUserId });
      const snapshot = await api.getSnapshot(sharedId, { signal });
      const shared = account.scope(sharedId);
      await scope.transact(async () => {
        const document = await scope.document();
        if (document?.publish?.attemptId !== attempt.attemptId) throw superseded();
        await requireRememberedProfile(account.db, account.profileId);
        const file = await scope.file();
        if (!file) throw new StorageError('not_found');
        await storeSharedCopy(shared, snapshot, file);
        await shared.patchDocument({ lastOpenedAt: document.lastOpenedAt });
        await scope.clearCanonical();
        await scope.clearOutbox();
        await scope.deleteFile();
        await scope.deleteDocument();
      });
      return { status: 'published', documentId: sharedId };
    } catch (error) {
      if (isUnavailable(error)) await this.restart(scope, attempt);
      throw error;
    }
  }

  /**
   * Undoes an attempt. Until the last step the server cannot have published the document, so
   * a copy it might still hold does no harm and the next attempt replaces it. In the last
   * step only the server knows whether publishing had succeeded, so it has to be asked.
   */
  private async abandon(scope: DocumentScope, attempt: PublishRecord, signal: AbortSignal): Promise<PublishOutcome> {
    this.report(scope.documentId, { ...INITIAL_PROGRESS, step: 'cancelling' });
    try {
      this.requireOwner(attempt);
      const { api } = this.options;
      const options = { signal, actingUserId: attempt.ownerUserId };
      const sharedId =
        attempt.sharedId ??
        (await api.listDocuments({ signal })).find((document) => document.publishKey === scope.documentId)?.id;
      if (sharedId !== undefined) await api.deleteDocument(sharedId, { ...options, onlyIfUnpublished: true });
    } catch (error) {
      if (error instanceof ApiError && error.is(409, 'already_published')) {
        await this.patchAttempt(scope, attempt, { cancelRequested: false });
        return this.complete(scope, attempt, signal);
      }
      if (attempt.stage === 'completing' && !isUnavailable(error)) {
        await this.patchAttempt(scope, attempt, { cancelRequested: false });
        throw error;
      }
      if (!(error instanceof ApiError) && !(error instanceof PublishError)) throw error;
    }
    await scope.transact(async () => {
      const document = await scope.document();
      if (document?.publish?.attemptId !== attempt.attemptId) throw superseded();
      await scope.clearOutbox();
      await scope.patchDocument({ publish: null });
    });
    return { status: 'cancelled' };
  }

  /**
   * The unfinished document disappeared from the server. Its receipts went with it, so the
   * marks are frozen again and the attempt starts over when the user continues.
   */
  private async restart(scope: DocumentScope, attempt: PublishRecord): Promise<void> {
    await scope.transact(async () => {
      const document = await scope.document();
      if (document?.publish?.attemptId !== attempt.attemptId) throw superseded();
      await this.freeze(scope, { ...document.publish, stage: 'uploading', sharedId: null });
    });
  }

  /** Another tab may have finished or cancelled the attempt while this one waited for the lock. */
  private async outcomeOfFinished(
    documentId: string,
    document: DocumentRecord | undefined,
  ): Promise<PublishOutcome> {
    if (document) return { status: 'cancelled' };
    const shared = await this.options.account()?.store.findPublished(documentId);
    if (!shared) throw new StorageError('not_found');
    return { status: 'published', documentId: shared.id };
  }

  private async patchAttempt(
    scope: DocumentScope,
    attempt: PublishRecord,
    patch: Partial<Pick<PublishRecord, 'stage' | 'sharedId' | 'error' | 'cancelRequested'>>,
  ): Promise<void> {
    await scope.transact(async () => {
      const document = await scope.document();
      if (document?.publish?.attemptId !== attempt.attemptId) throw superseded();
      await scope.patchDocument({ publish: { ...document.publish, ...patch } });
    });
  }

  private async recordFailure(scope: DocumentScope, error: unknown): Promise<void> {
    if (isAbortError(error)) return;
    await scope.transact(async () => {
      const document = await scope.document();
      if (document?.publish) await scope.patchDocument({ publish: { ...document.publish, error: toFailure(error) } });
    });
  }

  private requireAccount(): AccountContext {
    const account = this.options.account();
    if (!account) throw new PublishError('signed_out', 'Sign in to continue publishing this document.', true);
    return account;
  }

  /** Marks of one account's attempt are never sent, or cleaned up, under another account. */
  private requireOwner(attempt: PublishRecord): AccountContext {
    const account = this.requireAccount();
    if (account.user.id !== attempt.ownerUserId) {
      throw new PublishError(
        'wrong_account',
        'Publishing was started by another account. Sign in to that account to continue, or cancel.',
        true,
      );
    }
    return account;
  }

  private report(documentId: string, progress: PublishProgress | null): void {
    if (progress) this.progress.set(documentId, progress);
    else this.progress.delete(documentId);
    for (const listener of this.listeners) listener();
  }
}

const lockName = (documentId: string): string => `prw-publish:${documentId}`;

function superseded(): PublishError {
  return new PublishError('superseded', 'Publishing was restarted or cancelled in another tab.', false);
}

function isUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.is(404, 'document_unavailable');
}

function toFailure(error: unknown): PublishFailure {
  if (error instanceof PublishError) return { code: error.code, message: error.message, retryable: error.retryable };
  if (error instanceof StorageError) return { code: error.code, message: error.message, retryable: true };
  if (error instanceof ApiError) {
    if (isUnavailable(error)) {
      const message = 'The unfinished copy on the server was removed. Continue to upload the document again.';
      return { code: error.code, message, retryable: false };
    }
    const retryable = error.kind !== 'http' || error.status === 401 || error.status === 429 || error.status >= 500;
    return { code: error.code, message: error.detail, retryable };
  }
  console.error('Publishing stopped unexpectedly', error);
  return { code: 'unexpected', message: 'Publishing stopped unexpectedly. You can continue or cancel it.', retryable: false };
}
