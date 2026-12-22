import type { ApiClient, DownloadProgress, RequestOptions } from '../api/client';
import { ApiError } from '../api/errors';
import type { DocumentDto } from '../api/contract';
import { requireRememberedProfile } from '../storage/accountMeta';
import { toStorageError } from '../storage/errors';
import { requireTitle, type ProfileStore, type RemovalOptions, type RemovalResult } from '../storage/profileStore';
import { LOCAL_PROFILE, type DocumentRecord } from '../storage/records';
import { serverFields, sharedDocumentRecord, storeSharedCopy } from '../sync/apply';

export type LibraryApi = Pick<
  ApiClient,
  'listDocuments' | 'getSnapshot' | 'downloadFile' | 'renameDocument' | 'deleteDocument' | 'acceptInvitation'
>;

/** Operations on the list of shared documents that involve the server. */
export class SharedLibrary {
  constructor(private readonly api: LibraryApi) {}

  /**
   * Brings the locally stored document list in line with the server. A document that is no
   * longer offered stays, marked as revoked, if there is a copy of it on this device.
   */
  async refresh(store: ProfileStore, options: RequestOptions = {}): Promise<void> {
    const { db, profileId } = store;
    // Documents that appear while the request runs, for example by accepting an invitation,
    // are missing from its response without having been revoked.
    const knownBefore = await store.documentIds();
    const documents = await this.api.listDocuments(asOwnerOf(store, options));
    options.signal?.throwIfAborted();
    try {
      await db.transaction('rw', [db.documents, db.meta], async () => {
        await requireRememberedProfile(db, profileId);
        const listed = new Set<string>();
        for (const document of documents) {
          listed.add(document.id);
          if (await isBeingPublishedHere(store, document)) continue;
          const row = await db.documents.get([profileId, document.id]);
          const merged = sharedDocumentRecord(profileId, document, row);
          // Every write wakes up the library's live query, and this runs twice a minute.
          if (JSON.stringify(merged) !== JSON.stringify(row)) await db.documents.put(merged);
        }
        for (const row of await db.documents.where('profileId').equals(profileId).toArray()) {
          if (listed.has(row.id) || !knownBefore.has(row.id)) continue;
          if (!row.hasLocalCopy) await db.documents.delete([profileId, row.id]);
          else if (row.access === 'active') await db.documents.put({ ...row, access: 'revoked' });
        }
      });
    } catch (error) {
      throw toStorageError(error);
    }
  }

  /** Stores marks and original of a shared document on this device, both or neither. */
  async download(
    store: ProfileStore,
    documentId: string,
    options: RequestOptions & { readonly onProgress?: (progress: DownloadProgress) => void } = {},
  ): Promise<DocumentRecord> {
    const existing = await store.getDocument(documentId);
    if (existing?.hasLocalCopy) return existing;
    const snapshot = await this.api.getSnapshot(documentId, asOwnerOf(store, options));
    const file = await this.api.downloadFile(snapshot.document, options);
    options.signal?.throwIfAborted();
    const scope = store.scope(documentId);
    return scope.transact(async () => {
      await requireRememberedProfile(store.db, store.profileId);
      // Another tab may have been faster, and its copy may already have received newer changes.
      if (!(await scope.document())?.hasLocalCopy) await storeSharedCopy(scope, snapshot, file);
      return scope.requireDocument();
    });
  }

  async rename(store: ProfileStore, documentId: string, title: string, options?: RequestOptions): Promise<void> {
    const document = await this.api.renameDocument(documentId, requireTitle(title), asOwnerOf(store, options));
    const scope = store.scope(documentId);
    await scope.transact(async () => {
      if (await scope.document()) await scope.patchDocument(serverFields(document));
    });
  }

  /**
   * Deletes a shared document for everyone, and then its copy on this device. Refuses, like
   * removeLocalCopy, while the owner has changes in it that were never sent.
   */
  async delete(
    store: ProfileStore,
    documentId: string,
    options: RequestOptions & RemovalOptions = {},
  ): Promise<RemovalResult> {
    const unsynchronized = await store.unsynchronizedCount(documentId);
    if (unsynchronized > 0 && !options.discardUnsynchronized) return { removed: false, unsynchronized };
    try {
      await this.api.deleteDocument(documentId, asOwnerOf(store, options));
    } catch (error) {
      // Already deleted, for example on another device: the outcome is the desired one.
      if (!(error instanceof ApiError) || !error.is(404)) throw error;
    }
    const scope = store.scope(documentId);
    await scope.transact(async () => {
      await scope.clearCanonical();
      await scope.clearOutbox();
      await scope.deleteFile();
      await scope.deleteDocument();
    });
    return { removed: true, discarded: unsynchronized };
  }

  /** Accepts an invitation and lists the document. Its content is downloaded separately. */
  async acceptInvitation(
    store: ProfileStore,
    token: string,
    options?: RequestOptions,
  ): Promise<{ readonly document: DocumentRecord; readonly alreadyMember: boolean }> {
    const { document, alreadyMember } = await this.api.acceptInvitation(token, asOwnerOf(store, options));
    const scope = store.scope(document.id);
    const row = await scope.transact(async () => {
      await requireRememberedProfile(store.db, store.profileId);
      await scope.putDocument(sharedDocumentRecord(store.profileId, document, await scope.document()));
      return scope.requireDocument();
    });
    return { document: row, alreadyMember };
  }
}

/** Makes sure that the answer is about the account whose rows it changes. */
function asOwnerOf(store: ProfileStore, options: RequestOptions = {}): RequestOptions {
  return { signal: options.signal, actingUserId: store.author.userId ?? undefined };
}

/** An unfinished publication is already listed as the local document it comes from. */
async function isBeingPublishedHere(store: ProfileStore, document: DocumentDto): Promise<boolean> {
  if (document.publishedAt !== null || document.publishKey === null) return false;
  return (await store.db.documents.get([LOCAL_PROFILE, document.publishKey])) !== undefined;
}
