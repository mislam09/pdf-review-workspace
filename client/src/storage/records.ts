import type { Annotation, DocumentRole, Reply } from '../domain/model';
import type { OperationBody } from '../domain/operations';

/** 'local' for documents used without an account, otherwise the account the rows belong to. */
export type ProfileId = 'local' | `user:${string}`;

export const LOCAL_PROFILE: ProfileId = 'local';

export function accountProfile(userId: string): ProfileId {
  return `user:${userId}`;
}

/** The signed-in person a profile belongs to, as last confirmed by the server. */
export interface AccountUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
}

export type PublishStage = 'uploading' | 'ingesting' | 'completing';

export interface PublishFailure {
  readonly code: string;
  readonly message: string;
  /** Whether continuing the same attempt can succeed without changing the document. */
  readonly retryable: boolean;
}

/** Progress of turning a local document into a shared one. Editing is paused while it is set. */
export interface PublishRecord {
  readonly attemptId: string;
  readonly ownerUserId: string;
  /** Server document ID, known once the upload has been answered. */
  readonly sharedId: string | null;
  readonly stage: PublishStage;
  readonly startedAt: string;
  readonly error: PublishFailure | null;
  /** Asks the run, which may be in another tab, to stop and give way to the cancellation. */
  readonly cancelRequested: boolean;
}

export interface DocumentRecord {
  readonly profileId: ProfileId;
  /** The server's document ID in shared mode, a locally generated UUID otherwise. */
  readonly id: string;
  readonly mode: 'local' | 'shared';
  readonly title: string;
  readonly originalName: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly pageCount: number;
  readonly createdAt: string;
  readonly modifiedAt: string;
  readonly lastOpenedAt: string | null;
  /** False for a shared document that is only listed: its file and marks are not on this device. */
  readonly hasLocalCopy: boolean;
  readonly role: DocumentRole;
  /** 'revoked' when the server stopped offering the document but a copy remains here. */
  readonly access: 'active' | 'revoked';
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  /** Null for a local document, and for a shared one whose publication never finished. */
  readonly publishedAt: string | null;
  readonly publishKey: string | null;
  /** Sequence of the last server change applied to the canonical rows. */
  readonly cursor: number;
  /** Highest sequence the server has mentioned; larger than `cursor` when changes are waiting. */
  readonly serverSequence: number;
  /** Counts reported by the server, used only while there is no local copy to count. */
  readonly serverThreads: { readonly open: number; readonly resolved: number } | null;
  readonly publish: PublishRecord | null;
}

/** Kept apart from the document row so that listing the library never loads PDF bytes. */
export interface FileRecord {
  readonly profileId: ProfileId;
  readonly documentId: string;
  readonly blob: Blob;
}

interface CanonicalScope {
  readonly profileId: ProfileId;
  readonly documentId: string;
  /**
   * Latest revision that did not come from this device's own outbox. An edit form opened at
   * an older revision than this is based on text somebody else has since replaced.
   */
  readonly foreignRevision: number;
}

/** Last acknowledged server state (or, for a local document, simply the current state). */
export type AnnotationRecord = Annotation & CanonicalScope;
export type ReplyRecord = Reply & CanonicalScope;

export type OutboxState =
  /** Never left this device: may still be merged with later edits or dropped. */
  | 'queued'
  /** May have reached the server: ID and payload are frozen until its outcome is known. */
  | 'sent'
  /** Accepted, but the resulting change has not been pulled yet. */
  | 'acked'
  | 'conflict'
  | 'rejected';

interface OutboxFields {
  /** Assigned by IndexedDB; defines the order in which operations were made. */
  readonly seq: number;
  readonly opId: string;
  readonly profileId: ProfileId;
  readonly documentId: string;
  readonly entityId: string;
  /** For replies, the mark they belong to. */
  readonly parentId: string | null;
  /** Expected server revision; null until the operation before it on this entity is accepted. */
  readonly baseRevision: number | null;
  readonly afterOpId: string | null;
  readonly state: OutboxState;
  readonly createdAt: string;
  /** Time of the latest edit merged into this operation. */
  readonly editedAt: string;
  readonly sentAt: string | null;
  readonly ackSequence: number | null;
  readonly ackRevision: number | null;
  readonly code: string | null;
  readonly message: string | null;
  /** Newest known server state of an entity in conflict; a tombstone if it was deleted. */
  readonly remote: Annotation | Reply | null;
  /** What the author was looking at when editing. Lets a deleted mark be restored as a new one. */
  readonly base: Annotation | Reply | null;
  /** Set on the frozen operations of a publication attempt. */
  readonly attemptId: string | null;
}

export type OutboxRecord = OperationBody & OutboxFields;
export type NewOutboxRecord = OperationBody & Omit<OutboxFields, 'seq'>;

export interface MetaRecord {
  readonly key: string;
  readonly value: unknown;
}

export function toAnnotation(record: AnnotationRecord): Annotation {
  const { profileId: _profile, documentId: _document, foreignRevision: _foreign, ...annotation } = record;
  return annotation;
}

export function toReply(record: ReplyRecord): Reply {
  const { profileId: _profile, documentId: _document, foreignRevision: _foreign, ...reply } = record;
  return reply;
}
