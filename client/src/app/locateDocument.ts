import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';

export type DocumentLocation =
  /** Stored on this device and ready to open. */
  | { readonly kind: 'here'; readonly store: ProfileStore; readonly document: DocumentRecord }
  /** Offered to the account, but its file and marks are not on this device. */
  | { readonly kind: 'listed'; readonly document: DocumentRecord }
  /** Was a local document and has become this shared one. */
  | { readonly kind: 'moved'; readonly documentId: string }
  | { readonly kind: 'missing' };

/** Finds out where a document is, looking only at this device. */
export async function locateDocument(
  documentId: string,
  local: ProfileStore,
  account: ProfileStore | null,
): Promise<DocumentLocation> {
  const localDocument = await local.getDocument(documentId);
  if (localDocument) return { kind: 'here', store: local, document: localDocument };
  if (!account) return { kind: 'missing' };
  const shared = await account.getDocument(documentId);
  if (shared?.hasLocalCopy) return { kind: 'here', store: account, document: shared };
  if (shared) return { kind: 'listed', document: shared };
  // Bookmarks and other tabs may still use the ID from before the document was published.
  const published = await account.findPublished(documentId);
  return published ? { kind: 'moved', documentId: published.id } : { kind: 'missing' };
}
