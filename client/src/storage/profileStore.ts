import { LIMITS } from '../domain/model';
import { applyToAnnotation, applyToReply, isReplyOperation, type Author } from '../sync/effects';
import { countOperations, executePlan, type OutboxCounts } from '../sync/outbox';
import { planEdit, type Edit, type Stamp } from '../sync/outboxPlan';
import type { Viewer } from '../sync/permissions';
import { currentEntity, project, type Projection } from '../sync/project';
import { CommandError } from './commandError';
import type { ReviewDb } from './db';
import { DocumentScope } from './documentScope';
import { StorageError, toStorageError } from './errors';
import { sha256Hex } from './hash';
import { timeOrderedIds } from './ids';
import { forgetAccount, isRememberedProfile } from './accountMeta';
import {
  accountProfile,
  LOCAL_PROFILE,
  toAnnotation,
  toReply,
  type AccountUser,
  type DocumentRecord,
  type ProfileId,
} from './records';

/** Sources of time and identity, replaceable in tests. */
export interface StoreEnvironment {
  readonly now: () => string;
  /** UUIDs that sort in the order they were made. */
  readonly newId: () => string;
}

const browserStoreEnvironment: StoreEnvironment = {
  now: () => new Date().toISOString(),
  newId: timeOrderedIds(),
};

export interface ImportInput {
  readonly file: Blob;
  readonly originalName: string;
  /** Defaults to the file name without its extension. */
  readonly title?: string;
  /** Taken from actually parsing the file. */
  readonly pageCount: number;
}

export interface LibraryEntry {
  readonly document: DocumentRecord;
  readonly openThreads: number;
  readonly resolvedThreads: number;
  readonly counts: OutboxCounts;
}

export interface ReviewState extends Projection {
  readonly document: DocumentRecord;
  readonly viewer: Viewer;
  readonly counts: OutboxCounts;
}

/** An account in use on this device, with the only store that can read its documents. */
export interface AccountContext {
  readonly user: AccountUser;
  readonly store: ProfileStore;
}

/** `unsynchronized` is the number of changes that exist only on this device. */
export type RemovalResult =
  | { readonly removed: true; readonly discarded: number }
  | { readonly removed: false; readonly unsynchronized: number };

export interface RemovalOptions {
  /** Set after the user has agreed to lose changes that were never synchronized. */
  readonly discardUnsynchronized?: boolean;
}

const NO_OPERATIONS: OutboxCounts = { unsent: 0, acknowledged: 0, refused: 0 };

/**
 * Local storage as seen by one profile. A store never reads or writes rows of another one,
 * so whoever holds the store of an account only ever sees that account's documents.
 */
export class ProfileStore {
  private readonly editListeners = new Set<(documentId: string) => void>();

  constructor(
    readonly db: ReviewDb,
    readonly profileId: ProfileId,
    readonly author: Author,
    readonly environment: StoreEnvironment = browserStoreEnvironment,
  ) {}

  /** Documents that never leave this device. */
  static local(db: ReviewDb, environment?: StoreEnvironment): ProfileStore {
    return new ProfileStore(db, LOCAL_PROFILE, { userId: null, displayName: 'You' }, environment);
  }

  /** Shared documents of one account. */
  static account(db: ReviewDb, user: AccountUser, environment?: StoreEnvironment): ProfileStore {
    const author = { userId: user.id, displayName: user.displayName };
    return new ProfileStore(db, accountProfile(user.id), author, environment);
  }

  scope(documentId: string): DocumentScope {
    return new DocumentScope(this.db, this.profileId, documentId);
  }

  stamp(documentId: string): Stamp {
    const { now, newId } = this.environment;
    return { profileId: this.profileId, documentId, now: now(), newId };
  }

  viewerOf(document: DocumentRecord): Viewer {
    return {
      ...this.author,
      role: document.role,
      editable: document.access === 'active' && document.hasLocalCopy && document.publish === null,
    };
  }

  /**
   * Stores a PDF and its metadata in one transaction. Every import is a separate document,
   * even if the same bytes or the same name exist already.
   */
  async importDocument(input: ImportInput): Promise<DocumentRecord> {
    if (this.profileId !== LOCAL_PROFILE) throw new Error('Files are imported into the local profile');
    if (input.file.size > LIMITS.maxFileBytes) {
      throw new CommandError('limit_reached', 'This file is larger than 25 MiB, the most this application can open.');
    }
    if (input.pageCount > LIMITS.maxPages) {
      throw new CommandError('limit_reached', `This document has more than ${LIMITS.maxPages} pages.`);
    }
    // A picked file is only a reference to the disk. Reading it once guarantees that the
    // stored bytes are the ones that were hashed.
    const bytes = await input.file.arrayBuffer();
    const sha256 = await sha256Hex(bytes);
    const originalName = plainFileName(input.originalName);
    const now = this.environment.now();
    const document: DocumentRecord = {
      profileId: this.profileId,
      id: this.environment.newId(),
      mode: 'local',
      title: cleanTitle(input.title ?? originalName.replace(/\.pdf$/i, '')) || 'Untitled document',
      originalName,
      sha256,
      sizeBytes: bytes.byteLength,
      pageCount: input.pageCount,
      createdAt: now,
      modifiedAt: now,
      lastOpenedAt: null,
      hasLocalCopy: true,
      role: 'owner',
      access: 'active',
      ownerId: null,
      ownerName: null,
      publishedAt: null,
      publishKey: null,
      cursor: 0,
      serverSequence: 0,
      serverThreads: null,
      publish: null,
    };
    const scope = this.scope(document.id);
    await scope.transact(async () => {
      await this.db.documents.add(document);
      await scope.putFile(new Blob([bytes], { type: 'application/pdf' }));
    });
    return document;
  }

  /** All documents of this profile, most recently used first, with counts taken from their rows. */
  listDocuments(): Promise<LibraryEntry[]> {
    return this.read(async () => {
      const documents = await this.db.documents.where('profileId').equals(this.profileId).toArray();
      const entries: LibraryEntry[] = [];
      for (const document of documents) entries.push(await this.libraryEntry(document));
      const lastUse = ({ document }: LibraryEntry): string => document.lastOpenedAt ?? document.createdAt;
      return entries.sort((a, b) => (lastUse(a) < lastUse(b) ? 1 : lastUse(a) > lastUse(b) ? -1 : 0));
    });
  }

  private async libraryEntry(document: DocumentRecord): Promise<LibraryEntry> {
    if (!document.hasLocalCopy) {
      const { open = 0, resolved = 0 } = document.serverThreads ?? {};
      return { document, openThreads: open, resolvedThreads: resolved, counts: NO_OPERATIONS };
    }
    const scope = this.scope(document.id);
    const operations = document.mode === 'shared' ? await scope.operations() : [];
    const { marks } = project({
      viewer: this.viewerOf(document),
      annotations: await scope.annotations(),
      replies: [],
      operations: operations.filter((operation) => !isReplyOperation(operation)),
    });
    const resolvedThreads = marks.filter((mark) => mark.resolved).length;
    return {
      document,
      openThreads: marks.length - resolvedThreads,
      resolvedThreads,
      counts: countOperations(operations),
    };
  }

  async getDocument(documentId: string): Promise<DocumentRecord | null> {
    return this.read(async () => (await this.scope(documentId).document()) ?? null);
  }

  /** The shared document that a local one became after publishing, if this account published it. */
  async findPublished(localDocumentId: string): Promise<DocumentRecord | null> {
    return this.read(async () => {
      const documents = this.db.documents.where('profileId').equals(this.profileId);
      return (await documents.filter((document) => document.publishKey === localDocumentId).first()) ?? null;
    });
  }

  async documentIds(): Promise<Set<string>> {
    const keys = await this.read(() => this.db.documents.where('profileId').equals(this.profileId).primaryKeys());
    return new Set(keys.map(([, documentId]) => documentId));
  }

  /** Shared documents that are kept in step with the server. */
  listSynchronized(): Promise<DocumentRecord[]> {
    return this.read(() =>
      this.db.documents
        .where('profileId')
        .equals(this.profileId)
        .filter(({ mode, hasLocalCopy, access }) => mode === 'shared' && hasLocalCopy && access === 'active')
        .toArray(),
    );
  }

  /**
   * Everything the review screen shows, read in one transaction. Safe to use inside a Dexie
   * live query, which then runs again after each relevant change in any tab.
   */
  readReview(documentId: string): Promise<ReviewState | null> {
    return this.read(async () => {
      const scope = this.scope(documentId);
      const document = await scope.document();
      if (!document?.hasLocalCopy) return null;
      // The outbox of a local document only holds frozen copies of its marks for publishing.
      const operations = document.mode === 'shared' ? await scope.operations() : [];
      const viewer = this.viewerOf(document);
      const projection = project({
        viewer,
        annotations: (await scope.annotations()).map(toAnnotation),
        replies: (await scope.replies()).map(toReply),
        operations,
      });
      return { ...projection, document, viewer, counts: countOperations(operations) };
    });
  }

  async readFile(documentId: string): Promise<Blob> {
    const blob = await this.read(() => this.scope(documentId).file());
    if (!blob) throw new StorageError('not_found');
    return blob;
  }

  async readFileBytes(documentId: string): Promise<Uint8Array<ArrayBuffer>> {
    const blob = await this.readFile(documentId);
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** Renames a local document. Shared documents are renamed on the server by SharedLibrary. */
  async rename(documentId: string, title: string): Promise<void> {
    const cleaned = requireTitle(title);
    const scope = this.scope(documentId);
    await scope.transact(async () => {
      const document = await scope.requireDocument();
      if (document.mode === 'shared') throw new Error('Shared documents are renamed on the server');
      if (document.publish) throw publishingError();
      await scope.patchDocument({ title: cleaned, modifiedAt: this.environment.now() });
    });
  }

  async touchLastOpened(documentId: string): Promise<void> {
    const scope = this.scope(documentId);
    await scope.transact(() => scope.patchDocument({ lastOpenedAt: this.environment.now() }));
  }

  /** Changes that would be lost with the local data of one document, or of the whole profile. */
  async unsynchronizedCount(documentId?: string): Promise<number> {
    return this.read(async () => {
      const operations =
        documentId === undefined
          ? await this.db.outbox.where('profileId').equals(this.profileId).toArray()
          : await this.scope(documentId).operations();
      return lossOf(operations);
    });
  }

  /**
   * Removes a document's file, marks and outbox from this device. Refuses while changes
   * exist only here, unless told that the user agreed to lose them. A shared document that
   * is still accessible stays listed, so that it can be downloaded again.
   */
  async removeLocalCopy(documentId: string, options: RemovalOptions = {}): Promise<RemovalResult> {
    const scope = this.scope(documentId);
    return scope.transact(async () => {
      const document = await scope.requireDocument();
      if (document.publish) throw publishingError();
      const unsynchronized = lossOf(await scope.operations());
      if (unsynchronized > 0 && !options.discardUnsynchronized) return { removed: false, unsynchronized };
      await scope.clearCanonical();
      await scope.clearOutbox();
      await scope.deleteFile();
      if (document.mode === 'shared' && document.access === 'active') {
        await scope.patchDocument({ hasLocalCopy: false, cursor: 0 });
      } else {
        await scope.deleteDocument();
      }
      return { removed: true, discarded: unsynchronized };
    });
  }

  /**
   * Removes every row of this profile, under the same condition as removeLocalCopy. An
   * account is forgotten in the same transaction, so that a request which is still running
   * in another tab cannot store anything for it afterwards.
   */
  async clearProfile(options: RemovalOptions = {}): Promise<RemovalResult> {
    const { db, profileId } = this;
    const tables = [db.documents, db.files, db.annotations, db.replies, db.outbox];
    try {
      return await db.transaction('rw', [...tables, db.meta], async (): Promise<RemovalResult> => {
        const unsynchronized = lossOf(await db.outbox.where('profileId').equals(profileId).toArray());
        if (unsynchronized > 0 && !options.discardUnsynchronized) return { removed: false, unsynchronized };
        for (const table of tables) await table.where('profileId').equals(profileId).delete();
        if (await isRememberedProfile(db, profileId)) await forgetAccount(db);
        return { removed: true, discarded: unsynchronized };
      });
    } catch (error) {
      throw toStorageError(error);
    }
  }

  /**
   * Records one edit. For a local document the marks themselves change; for a shared one the
   * edit goes to the outbox and the marks wait for the server. Must run inside the scope's
   * transaction, after permissions have been checked.
   */
  async applyMutation(scope: DocumentScope, document: DocumentRecord, edit: Edit, seenRevision: number): Promise<void> {
    if (document.mode === 'local') return this.applyLocalMutation(scope, edit);
    const around = await scope.operationsAround(edit.entityId);
    const chain = around.filter((operation) => operation.entityId === edit.entityId);
    const canonical = isReplyOperation(edit)
      ? await scope.reply(edit.entityId)
      : await scope.annotation(edit.entityId);
    const entity = canonical && ('kind' in canonical ? toAnnotation(canonical) : toReply(canonical));
    const plan = planEdit(
      edit,
      {
        chain,
        below: around.filter((operation) => operation.entityId !== edit.entityId),
        canonicalRevision: canonical?.revision ?? 0,
        foreignRevision: canonical?.foreignRevision ?? 0,
        seenRevision,
        before: currentEntity(entity ?? null, chain, this.author),
      },
      this.stamp(document.id),
    );
    await executePlan(scope, plan);
  }

  private async applyLocalMutation(scope: DocumentScope, edit: Edit): Promise<void> {
    const now = this.environment.now();
    const effect = { ...edit, createdAt: now, editedAt: now };
    if (isReplyOperation(edit)) {
      const current = await scope.reply(edit.entityId);
      const next = applyToReply(current ? toReply(current) : null, effect, this.author);
      if (next) await scope.putReply({ ...next, revision: next.revision + 1 }, 0);
      else await scope.deleteReply(edit.entityId);
    } else {
      const current = await scope.annotation(edit.entityId);
      const next = applyToAnnotation(current ? toAnnotation(current) : null, effect, this.author);
      if (next) await scope.putAnnotation({ ...next, revision: next.revision + 1 }, 0);
      else await scope.deleteAnnotation(edit.entityId);
    }
    await scope.patchDocument({ modifiedAt: now });
  }

  /** Tells the synchronization code that a shared document has something new to send. */
  onSharedEdit(listener: (documentId: string) => void): () => void {
    this.editListeners.add(listener);
    return () => this.editListeners.delete(listener);
  }

  notifySharedEdit(documentId: string): void {
    for (const listener of this.editListeners) listener(documentId);
  }

  private async read<T>(work: () => Promise<T>): Promise<T> {
    const { db } = this;
    try {
      return await db.transaction('r', [db.documents, db.files, db.annotations, db.replies, db.outbox], work);
    } catch (error) {
      throw toStorageError(error);
    }
  }
}

/** Acknowledged operations are safe on the server; the copies made for publishing are not edits. */
function lossOf(operations: Parameters<typeof countOperations>[0]): number {
  const { unsent, refused } = countOperations(operations.filter((operation) => operation.attemptId === null));
  return unsent + refused;
}

export function publishingError(): CommandError {
  return new CommandError(
    'publishing',
    'This document is being published. Wait until that has finished, or cancel it to continue editing.',
  );
}

const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * Invisible characters that force a writing direction. The server removes them as well: a title
 * that leaves one open would reverse the words of the interface that come after it.
 */
const DIRECTION_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;

/** File names are only labels here, but a path or control characters would still be confusing. */
function plainFileName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? '';
  return base.replace(CONTROL_CHARACTERS, '').replace(DIRECTION_CONTROLS, '').toWellFormed().trim() || 'document.pdf';
}

function cleanTitle(title: string): string {
  return title.replace(DIRECTION_CONTROLS, '').replace(CONTROL_CHARACTERS, ' ').trim().slice(0, LIMITS.maxTitleLength).toWellFormed().trim();
}

/** Checks a title typed by the user; the same rules apply to local and shared documents. */
export function requireTitle(title: string): string {
  const trimmed = title.replace(DIRECTION_CONTROLS, '').trim();
  if (trimmed === '') throw new CommandError('invalid', 'Enter a title.');
  if (trimmed.length > LIMITS.maxTitleLength) {
    throw new CommandError('invalid', `Use at most ${LIMITS.maxTitleLength} characters for the title.`);
  }
  return cleanTitle(trimmed);
}
