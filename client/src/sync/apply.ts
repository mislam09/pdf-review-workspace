import type { ChangeDto, ChangesDto, DocumentDto, SnapshotDto } from '../api/contract';
import type { Annotation, Reply } from '../domain/model';
import type { DocumentScope } from '../storage/documentScope';
import type { DocumentRecord, OutboxRecord, ProfileId } from '../storage/records';
import { isAnnotation } from './effects';
import { executePlan } from './outbox';
import { planRemoteUpdate, planResult } from './outboxPlan';

export interface PullOutcome {
  /** Last applied sequence. */
  readonly cursor: number;
  /** True while the server has changes beyond the cursor. */
  readonly behind: boolean;
  /** True when the next change needed is not in the response: only a snapshot can help. */
  readonly gap: boolean;
}

/** The part of a document row that is a copy of what the server says about it. */
export function serverFields(document: DocumentDto): Pick<
  DocumentRecord,
  'title' | 'originalName' | 'role' | 'ownerId' | 'ownerName' | 'publishedAt' | 'publishKey' | 'access'
> {
  const { title, originalName, role, ownerId, ownerName, publishedAt, publishKey } = document;
  return { title, originalName, role, ownerId, ownerName, publishedAt, publishKey, access: 'active' };
}

/** Row for a shared document, keeping what only this device knows about it. */
export function sharedDocumentRecord(
  profileId: ProfileId,
  document: DocumentDto,
  previous: DocumentRecord | undefined,
): DocumentRecord {
  return {
    ...serverFields(document),
    profileId,
    id: document.id,
    mode: 'shared',
    sha256: document.sha256,
    sizeBytes: document.sizeBytes,
    pageCount: document.pageCount,
    createdAt: document.createdAt,
    modifiedAt: document.modifiedAt,
    lastOpenedAt: previous?.lastOpenedAt ?? null,
    hasLocalCopy: previous?.hasLocalCopy ?? false,
    cursor: previous?.cursor ?? 0,
    serverSequence: Math.max(previous?.serverSequence ?? 0, document.latestSequence),
    serverThreads: { open: document.openThreads, resolved: document.resolvedThreads },
    publish: null,
  };
}

/**
 * Stores a complete copy of a shared document: metadata, marks and file together. Must run
 * inside the scope's transaction. Operations that are still in the outbox are not touched.
 */
export async function storeSharedCopy(scope: DocumentScope, snapshot: SnapshotDto, file: Blob): Promise<void> {
  const record = sharedDocumentRecord(scope.profileId, snapshot.document, await scope.document());
  await replaceCanonical(scope, snapshot);
  await scope.putFile(file);
  await scope.putDocument({ ...record, hasLocalCopy: true, cursor: snapshot.sequence });
}

/** Whether review rows may still be written: the copy can be removed while a request is running. */
function acceptsServerState(document: DocumentRecord | undefined): document is DocumentRecord {
  return document !== undefined && document.mode === 'shared' && document.hasLocalCopy;
}

/**
 * Applies the contiguous run of changes that follows the cursor. Canonical rows, the cursor
 * and the removal of acknowledged operations are committed together, so a crash can never
 * leave an edit counted twice or dropped. Returns null if the local copy no longer exists.
 */
export function applyChanges(scope: DocumentScope, response: ChangesDto): Promise<PullOutcome | null> {
  return scope.transact(async () => {
    const document = await scope.document();
    if (!acceptsServerState(document)) return null;

    let { cursor, modifiedAt } = document;
    let gap = false;
    for (const change of response.changes) {
      if (change.sequence <= cursor) continue;
      if (change.sequence !== cursor + 1) {
        gap = true;
        break;
      }
      await applyChange(scope, change);
      cursor = change.sequence;
      modifiedAt = change.at;
    }

    const operations = await scope.operations();
    await scope.deleteOperations(settledBy(operations, cursor));
    const serverSequence = Math.max(response.latestSequence, cursor);
    if (cursor !== document.cursor || serverSequence !== document.serverSequence) {
      await scope.patchDocument({ cursor, serverSequence, modifiedAt });
    }
    return { cursor, behind: cursor < serverSequence, gap };
  });
}

async function applyChange(scope: DocumentScope, change: ChangeDto): Promise<void> {
  const entity = change.annotation ?? change.reply;
  const own = await scope.operationById(change.opId);
  const related = await scope.operationsAround(entity.id);

  if (own) {
    // The change proves that the operation was accepted, even if its response never arrived.
    const { opId } = change;
    await executePlan(
      scope,
      planResult(
        related,
        { opId, status: 'accepted', sequence: change.sequence, revision: entity.revision, code: null, message: null, current: null },
        change.sequence,
      ),
    );
  }
  await executePlan(scope, planRemoteUpdate(related, entity));
  await storeEntity(scope, entity, own !== undefined);
}

async function storeEntity(scope: DocumentScope, entity: Annotation | Reply, own: boolean): Promise<void> {
  if (isAnnotation(entity)) {
    if (entity.deleted) return scope.deleteAnnotation(entity.id);
    const known = await scope.annotation(entity.id);
    if (!isOlder(entity, known)) await scope.putAnnotation(entity, foreignRevisionAfter(entity, known, own));
    return;
  }
  if (entity.deleted) return scope.deleteReply(entity.id);
  const known = await scope.reply(entity.id);
  if (!isOlder(entity, known)) await scope.putReply(entity, foreignRevisionAfter(entity, known, own));
}

/** A version that came with a refusal is ahead of the change feed until the feed catches up. */
function isOlder(entity: Annotation | Reply, known: { readonly revision: number } | undefined): boolean {
  return known !== undefined && known.revision > entity.revision;
}

function foreignRevisionAfter(
  entity: Annotation | Reply,
  known: { readonly foreignRevision: number } | undefined,
  own: boolean,
): number {
  return own ? (known?.foreignRevision ?? 0) : entity.revision;
}

function settledBy(operations: readonly OutboxRecord[], cursor: number): number[] {
  return operations
    .filter((operation) => operation.state === 'acked' && (operation.ackSequence ?? 0) <= cursor)
    .map((operation) => operation.seq);
}

export interface SnapshotOptions {
  /**
   * The server's sequence is lower than ours, so it was restored from an older backup.
   * Accepted operations beyond the snapshot are sent again; it no longer knows them.
   */
  readonly serverRewound?: boolean;
}

/**
 * Replaces the canonical rows with a consistent snapshot. Operations that are queued, sent
 * or need attention are kept: the snapshot says nothing about whether they arrived.
 * Returns null if the local copy no longer exists.
 */
export function applySnapshot(
  scope: DocumentScope,
  snapshot: SnapshotDto,
  options: SnapshotOptions = {},
): Promise<PullOutcome | null> {
  return scope.transact(async () => {
    const document = await scope.document();
    if (!acceptsServerState(document)) return null;
    await replaceCanonical(scope, snapshot);

    const live = new Map<string, Annotation | Reply>();
    for (const entity of [...snapshot.annotations, ...snapshot.replies]) live.set(entity.id, entity);
    const operations = await scope.operations();
    await scope.deleteOperations(settledBy(operations, snapshot.sequence));
    for (const operation of operations) {
      if (operation.state === 'conflict' && operation.remote) {
        const remote = live.get(operation.entityId) ?? { ...operation.remote, deleted: true };
        await scope.putOperation({ ...operation, remote });
      }
      if (options.serverRewound && operation.state === 'acked' && (operation.ackSequence ?? 0) > snapshot.sequence) {
        await scope.putOperation({ ...operation, state: 'sent', ackSequence: null, ackRevision: null });
      }
    }

    const serverSequence = Math.max(snapshot.sequence, snapshot.document.latestSequence);
    await scope.patchDocument({
      ...serverFields(snapshot.document),
      modifiedAt: snapshot.document.modifiedAt,
      cursor: snapshot.sequence,
      serverSequence,
    });
    return { cursor: snapshot.sequence, behind: snapshot.sequence < serverSequence, gap: false };
  });
}

/** Must run inside a transaction. */
async function replaceCanonical(scope: DocumentScope, snapshot: SnapshotDto): Promise<void> {
  const previous = new Map<string, { revision: number; foreignRevision: number }>();
  for (const row of [...(await scope.annotations()), ...(await scope.replies())]) previous.set(row.id, row);
  await scope.clearCanonical();
  // An unchanged revision keeps its origin; anything newer may be somebody else's edit.
  const foreignRevision = (entity: Annotation | Reply): number => {
    const known = previous.get(entity.id);
    return known?.revision === entity.revision ? known.foreignRevision : entity.revision;
  };
  await scope.putCanonical(snapshot.annotations, snapshot.replies, foreignRevision);
}
