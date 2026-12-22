import type { DocumentRole } from '../domain/model';

/** Whoever is looking at a document, and what the document's state currently allows them. */
export interface Viewer {
  /** Null for documents used without an account. */
  readonly userId: string | null;
  readonly displayName: string;
  readonly role: DocumentRole;
  /** False while edits cannot be accepted at all: access revoked or publication running. */
  readonly editable: boolean;
}

export interface MarkPermissions {
  readonly edit: boolean;
  readonly delete: boolean;
  readonly resolve: boolean;
  readonly reply: boolean;
}

export interface ReplyPermissions {
  readonly edit: boolean;
  readonly delete: boolean;
}

export function isAuthor(viewer: Viewer, authorId: string | null): boolean {
  return authorId === viewer.userId;
}

export function canWrite(viewer: Viewer): boolean {
  return viewer.editable && viewer.role !== 'viewer';
}

/**
 * The server applies the same rules to every operation; these exist so that the UI does not
 * offer an action that would come back rejected. An owner moderates (delete, resolve) but
 * never rewrites what somebody else wrote.
 */
export function markPermissions(viewer: Viewer, authorId: string | null): MarkPermissions {
  const write = canWrite(viewer);
  const author = isAuthor(viewer, authorId);
  const moderate = write && (author || viewer.role === 'owner');
  return { edit: write && author, delete: moderate, resolve: moderate, reply: write };
}

export function replyPermissions(viewer: Viewer, authorId: string | null): ReplyPermissions {
  const { edit, delete: remove } = markPermissions(viewer, authorId);
  return { edit, delete: remove };
}
