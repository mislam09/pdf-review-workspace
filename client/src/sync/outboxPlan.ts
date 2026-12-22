import type { Annotation, Reply } from '../domain/model';
import type { Operation, OperationBody } from '../domain/operations';
import type { OperationResultDto } from '../api/contract';
import type { NewOutboxRecord, OutboxRecord, ProfileId } from '../storage/records';
import { isAnnotation } from './effects';
import { compareAge, draftOf, isBlocked } from './project';

/**
 * Pure rules of the outbox. Each function looks at a few operations and returns the writes
 * that have to happen together; outbox.ts runs them inside a transaction.
 *
 * Two invariants hold throughout:
 *  - an operation that may have reached the server is never altered, merged or renumbered;
 *  - `baseRevision` only ever comes from the version the author saw, or from the receipt of
 *    their own previous operation. Taking it from newer server state would make the server
 *    accept an edit that silently replaces somebody else's.
 */
export interface OutboxPlan {
  readonly add: readonly NewOutboxRecord[];
  readonly put: readonly OutboxRecord[];
  readonly remove: readonly number[];
}

const NOTHING: OutboxPlan = { add: [], put: [], remove: [] };

const seqs = (operations: readonly OutboxRecord[]): number[] => operations.map((operation) => operation.seq);

export interface Stamp {
  readonly profileId: ProfileId;
  readonly documentId: string;
  readonly now: string;
  readonly newId: () => string;
}

export type Edit = OperationBody & {
  readonly entityId: string;
  /** For replies, the mark they belong to. */
  readonly parentId: string | null;
};

export interface EditContext {
  /** Unfinished operations on the edited entity, oldest first. None of them is blocked. */
  readonly chain: readonly OutboxRecord[];
  /** Unfinished operations on replies below the edited mark. */
  readonly below: readonly OutboxRecord[];
  /** Revision of the canonical row; 0 when the server has never confirmed the entity. */
  readonly canonicalRevision: number;
  readonly foreignRevision: number;
  /** Revision on screen when the author started editing. */
  readonly seenRevision: number;
  /** The entity as the author saw it, kept for restoring it if it turns out to be deleted. */
  readonly before: Annotation | Reply | null;
}

type Position = Pick<NewOutboxRecord, 'baseRevision' | 'afterOpId' | 'base'>;

/** `editedAt` differs from `createdAt` only for a creation that already absorbed later edits. */
function newOperation(
  stamp: Stamp,
  edit: Edit,
  position: Position,
  times: { readonly createdAt: string; readonly editedAt: string } = { createdAt: stamp.now, editedAt: stamp.now },
): NewOutboxRecord {
  return {
    ...edit,
    ...position,
    ...times,
    opId: stamp.newId(),
    profileId: stamp.profileId,
    documentId: stamp.documentId,
    state: 'queued',
    sentAt: null,
    ackSequence: null,
    ackRevision: null,
    code: null,
    message: null,
    remote: null,
    attemptId: null,
  };
}

/** Adds one local edit to the outbox, merging it into operations that were never sent. */
export function planEdit(edit: Edit, context: EditContext, stamp: Stamp): OutboxPlan {
  const { chain, below } = context;
  const queued = chain.filter((operation) => operation.state === 'queued');
  // An unsent edit covers any version that arrived after the one it was made on. That newer
  // version is the unsent edit's own conflict and says nothing about what the author saw.
  const coveredFrom = chain.find((operation) => operation.state !== 'acked')?.baseRevision ?? Infinity;
  // Somebody replaced this version after it was opened for editing. Keeping the old revision
  // makes the server report a conflict instead of accepting the overwrite. (An existing
  // entity has at least revision 1.)
  const isOutdated = Math.min(context.foreignRevision, coveredFrom) > context.seenRevision;
  const outdatedBase = isOutdated ? Math.max(1, context.seenRevision) : null;
  const lowered = (revision: number | null): number | null =>
    outdatedBase === null ? revision : Math.min(revision ?? outdatedBase, outdatedBase);

  if (edit.type === 'annotation.create' || edit.type === 'reply.create') {
    return { ...NOTHING, add: [newOperation(stamp, edit, { baseRevision: 0, afterOpId: null, base: null })] };
  }

  if (edit.type === 'annotation.delete' || edit.type === 'reply.delete') {
    const neverSent = queued.some(
      (operation) => operation.type === 'annotation.create' || operation.type === 'reply.create',
    );
    if (neverSent) return { ...NOTHING, remove: seqs([...chain, ...below]) };
    const earliest = queued[0];
    const position = earliest
      ? { baseRevision: lowered(earliest.baseRevision), afterOpId: earliest.afterOpId, base: earliest.base }
      : nextPosition(context, outdatedBase);
    return { ...NOTHING, add: [newOperation(stamp, edit, position)], remove: seqs(queued) };
  }

  for (const operation of queued) {
    const payload = mergedPayload(operation, edit);
    if (payload === null) continue;
    const merged = {
      ...operation,
      payload,
      editedAt: stamp.now,
      baseRevision: lowered(operation.baseRevision),
    } as OutboxRecord; // `mergedPayload` returns the payload type that belongs to `operation.type`.
    return { ...NOTHING, put: [merged] };
  }
  return { ...NOTHING, add: [newOperation(stamp, edit, nextPosition(context, outdatedBase))] };
}

function nextPosition(context: EditContext, outdatedBase: number | null): Position {
  const previous = context.chain.at(-1);
  const afterOpId = previous?.opId ?? null;
  const { before: base } = context;
  if (outdatedBase !== null) return { baseRevision: outdatedBase, afterOpId, base };
  // Unknown (null) until the previous operation is accepted and its receipt names a revision.
  if (previous) return { baseRevision: previous.ackRevision, afterOpId, base };
  return { baseRevision: context.canonicalRevision, afterOpId, base };
}

function mergedPayload(target: OutboxRecord, edit: Edit): OutboxRecord['payload'] | null {
  if (edit.type === 'annotation.update') {
    if (target.type === 'annotation.create') return { ...target.payload, ...edit.payload };
    if (target.type === 'annotation.update') return edit.payload;
  }
  if (edit.type === 'annotation.setResolved' && target.type === 'annotation.setResolved') return edit.payload;
  if (edit.type === 'reply.update') {
    if (target.type === 'reply.create') return { ...target.payload, ...edit.payload };
    if (target.type === 'reply.update') return edit.payload;
  }
  return null;
}

export interface BatchLimits {
  readonly maxOperations: number;
  readonly maxBytes: number;
}

export function toOperation(record: OutboxRecord): Operation {
  const { opId, entityId, type, payload, baseRevision } = record;
  if (baseRevision === null) throw new Error(`Operation ${opId} has no expected revision yet`);
  // The record is a union discriminated by `type`; taking it apart loses that link for the compiler.
  return { opId, entityId, expectedRevision: baseRevision, type, payload } as Operation;
}

/**
 * Picks the operations to send next, in the order they were made. Operations already marked
 * as sent are included again: their outcome is unknown and the server recognises their IDs.
 */
export function selectBatch(operations: readonly OutboxRecord[], limits: BatchLimits): OutboxRecord[] {
  const encoder = new TextEncoder();
  const unconfirmedMarks = new Set<string>();
  const blockedEntities = new Set<string>();
  for (const operation of operations) {
    if (operation.type === 'annotation.create' && operation.state !== 'acked') unconfirmedMarks.add(operation.entityId);
    if (isBlocked(operation)) blockedEntities.add(operation.entityId);
  }

  const batch: OutboxRecord[] = [];
  const busyEntities = new Set<string>();
  /** Marks with a reply operation that must still be sent, but not in this batch. */
  const marksWithLaterReplies = new Set<string>();
  let bytes = 0;

  for (const operation of operations) {
    if (operation.state === 'acked') continue;
    const isNext = !busyEntities.has(operation.entityId);
    busyEntities.add(operation.entityId);
    if (blockedEntities.has(operation.entityId)) continue;

    const waitsForParent = operation.type === 'reply.create' && unconfirmedMarks.has(operation.parentId ?? '');
    // Deleting the mark first would turn the author's own earlier reply edits into conflicts.
    const waitsForReplies = operation.type === 'annotation.delete' && marksWithLaterReplies.has(operation.entityId);
    const ready = operation.state === 'sent' || (operation.baseRevision !== null && !waitsForParent && !waitsForReplies);
    if (!isNext || !ready) {
      if (operation.parentId !== null) marksWithLaterReplies.add(operation.parentId);
      continue;
    }

    const size = encoder.encode(JSON.stringify(toOperation(operation))).length;
    if (batch.length === limits.maxOperations || (batch.length > 0 && bytes + size > limits.maxBytes)) break;
    batch.push(operation);
    bytes += size;
  }
  return batch;
}

export function markSent(batch: readonly OutboxRecord[], now: string): OutboxRecord[] {
  return batch.map((operation) => (operation.state === 'sent' ? operation : { ...operation, state: 'sent', sentAt: now }));
}

/**
 * Applies the outcome of one operation. `related` holds the operations on the same entity
 * and on replies below it; `cursor` is the last server change already applied locally.
 */
export function planResult(
  related: readonly OutboxRecord[],
  result: Pick<OperationResultDto, 'opId' | 'status' | 'sequence' | 'revision' | 'code' | 'message' | 'current'>,
  cursor: number,
): OutboxPlan {
  const operation = related.find((candidate) => candidate.opId === result.opId);
  // Pulling the change can settle the operation before its receipt arrives.
  if (operation?.state !== 'sent') return NOTHING;

  if (result.status === 'accepted') {
    const successors = related
      .filter((candidate) => candidate.afterOpId === operation.opId && candidate.baseRevision === null)
      .map((candidate) => ({ ...candidate, baseRevision: result.revision }));
    if (result.sequence !== null && result.sequence <= cursor) {
      return { add: [], put: successors, remove: [operation.seq] };
    }
    const acked: OutboxRecord = {
      ...operation,
      state: 'acked',
      ackSequence: result.sequence,
      ackRevision: result.revision,
    };
    return { add: [], put: [acked, ...successors], remove: [] };
  }

  const chain = chainFrom(related, operation);
  const wantsDeletion = chain.some(({ type }) => type === 'annotation.delete' || type === 'reply.delete');
  const isCreation = operation.type === 'annotation.create' || operation.type === 'reply.create';
  const isGone =
    (isCreation && result.status === 'rejected') ||
    result.code === 'entity_deleted' ||
    result.code === 'entity_not_found' ||
    result.code === 'parent_deleted';
  if (wantsDeletion && isGone) {
    // The author finally wanted this entity not to exist, and it does not.
    return { ...NOTHING, remove: seqs([...chain, ...(isCreation ? repliesBelow(related, operation) : [])]) };
  }

  const remote = result.current && (result.current.annotation ?? result.current.reply);
  return {
    ...NOTHING,
    put: [
      {
        ...operation,
        state: result.status === 'conflict' ? 'conflict' : 'rejected',
        code: result.code,
        message: result.message,
        remote: remote ?? null,
      },
    ],
  };
}

/** The operation and every later one on the same entity. */
export function chainFrom(related: readonly OutboxRecord[], operation: OutboxRecord): OutboxRecord[] {
  return related.filter((candidate) => candidate.entityId === operation.entityId && candidate.seq >= operation.seq);
}

function repliesBelow(related: readonly OutboxRecord[], operation: OutboxRecord): OutboxRecord[] {
  return related.filter((candidate) => candidate.parentId === operation.entityId);
}

/** Drops a refused operation, everything built on it, and replies to a mark that never came to exist. */
export function planDrop(related: readonly OutboxRecord[], blocked: OutboxRecord): OutboxPlan {
  const orphans = blocked.type === 'annotation.create' ? repliesBelow(related, blocked) : [];
  return { ...NOTHING, remove: seqs([...chainFrom(related, blocked), ...orphans]) };
}

/** Replaces a refused operation and the edits after it with equivalent new ones. */
function refold(
  chain: readonly OutboxRecord[],
  mine: Annotation | Reply | null,
  baseRevision: number,
  base: Annotation | Reply | null,
  stamp: Stamp,
): NewOutboxRecord[] {
  const [first] = chain;
  if (!first) return [];
  const target = { entityId: first.entityId, parentId: first.parentId };
  const edits: Edit[] = [];
  if (mine === null) {
    edits.push(
      first.type.startsWith('reply.')
        ? { ...target, type: 'reply.delete', payload: {} }
        : { ...target, type: 'annotation.delete', payload: {} },
    );
  } else if (isAnnotation(mine)) {
    const { color, body } = mine;
    if (chain.some(({ type }) => type === 'annotation.update')) {
      edits.push({ ...target, type: 'annotation.update', payload: { color, body } });
    }
    if (chain.some(({ type }) => type === 'annotation.setResolved')) {
      edits.push({ ...target, type: 'annotation.setResolved', payload: { resolved: mine.resolved } });
    }
  } else {
    edits.push({ ...target, type: 'reply.update', payload: { body: mine.body } });
  }
  return linked(edits, { baseRevision, afterOpId: null, base }, stamp);
}

/** Queues several operations on one entity so that each waits for the one before it. */
function linked(edits: readonly Edit[], start: Position, stamp: Stamp, createdAt = stamp.now): NewOutboxRecord[] {
  const operations: NewOutboxRecord[] = [];
  for (const edit of edits) {
    const previous = operations.at(-1);
    const position = previous ? { ...start, baseRevision: null, afterOpId: previous.opId } : start;
    operations.push(newOperation(stamp, edit, position, { createdAt, editedAt: stamp.now }));
  }
  return operations;
}

/** Edits that create `mine` from nothing under the given ID. */
function creation(mine: Annotation | Reply, entityId: string): Edit[] {
  if (!isAnnotation(mine)) {
    const { annotationId, body } = mine;
    return [{ type: 'reply.create', entityId, parentId: annotationId, payload: { annotationId, body } }];
  }
  const { pageIndex, color, body, quote, resolved } = mine;
  const details = { pageIndex, color, body, quote };
  const payload =
    mine.kind === 'highlight'
      ? { kind: mine.kind, geometry: mine.geometry, ...details }
      : mine.kind === 'area'
        ? { kind: mine.kind, geometry: mine.geometry, ...details }
        : { kind: mine.kind, geometry: mine.geometry, ...details };
  const create: Edit = { type: 'annotation.create', entityId, parentId: null, payload };
  return resolved
    ? [create, { type: 'annotation.setResolved', entityId, parentId: null, payload: { resolved } }]
    : [create];
}

/** Sends the author's version again, this time based on the server version they were shown. */
export function planReapply(
  related: readonly OutboxRecord[],
  conflict: OutboxRecord,
  mine: Annotation | Reply | null,
  stamp: Stamp,
): OutboxPlan {
  const chain = chainFrom(related, conflict);
  const remote = conflict.remote;
  if (remote === null || remote.deleted) throw new Error('Only a conflict with an existing server version can be reapplied');
  return { ...NOTHING, remove: seqs(chain), add: refold(chain, mine, remote.revision, remote, stamp) };
}

/** Sends a rejected change again under a new operation ID, with its original precondition. */
export function planRetry(
  related: readonly OutboxRecord[],
  rejected: OutboxRecord,
  mine: Annotation | Reply | null,
  stamp: Stamp,
): OutboxPlan {
  const chain = chainFrom(related, rejected);
  const isCreation = rejected.type === 'annotation.create' || rejected.type === 'reply.create';
  if (isCreation && mine !== null) {
    const start = { baseRevision: 0, afterOpId: null, base: null };
    return { ...NOTHING, remove: seqs(chain), add: linked(creation(mine, rejected.entityId), start, stamp, rejected.createdAt) };
  }
  return { ...NOTHING, remove: seqs(chain), add: refold(chain, mine, rejected.baseRevision ?? 1, rejected.base, stamp) };
}

/**
 * Recreates a deleted mark or reply from the author's version under a new ID, which is the
 * only way back: the server keeps the tombstone of the old one for good. The author's own
 * unsent or refused replies to the mark move along with it.
 */
export function planRestoreAsNew(
  related: readonly OutboxRecord[],
  blocked: OutboxRecord,
  mine: Annotation | Reply,
  entityId: string,
  stamp: Stamp,
): OutboxPlan {
  const start = { baseRevision: 0, afterOpId: null, base: null };
  const add = linked(creation(mine, entityId), start, stamp);
  const remove = seqs(chainFrom(related, blocked));
  if (isAnnotation(mine)) {
    const replies = repliesBelow(related, blocked).filter((operation) => operation.type === 'reply.create');
    for (const reply of replies) {
      const chain = chainFrom(related, reply);
      const draft = draftOf(chain, { userId: mine.authorId, displayName: mine.authorName });
      if ((reply.state !== 'queued' && reply.state !== 'rejected') || draft === null || isAnnotation(draft)) continue;
      remove.push(...seqs(chain));
      add.push(
        ...linked(creation({ ...draft, annotationId: entityId }, reply.entityId), start, stamp, reply.createdAt),
      );
    }
  }
  return { ...NOTHING, add, remove };
}

/**
 * Operations that recreate a local document's marks and replies on the server: each mark
 * before its resolved state, and that before the replies.
 */
export function planPublication(
  annotations: readonly Annotation[],
  replies: readonly Reply[],
  attemptId: string,
  stamp: Stamp,
): NewOutboxRecord[] {
  const start = { baseRevision: 0, afterOpId: null, base: null };
  return [...[...annotations].sort(compareAge), ...[...replies].sort(compareAge)]
    .flatMap((entity) => linked(creation(entity, entity.id), start, stamp, entity.createdAt))
    .map((operation) => ({ ...operation, attemptId }));
}

/** Keeps the server version shown for a refused operation up to date as newer changes arrive. */
export function planRemoteUpdate(related: readonly OutboxRecord[], entity: Annotation | Reply): OutboxPlan {
  const put: OutboxRecord[] = [];
  for (const operation of related) {
    if (operation.state !== 'conflict') continue;
    if (operation.entityId === entity.id) put.push({ ...operation, remote: entity });
    // Deleting a mark deletes its replies without a separate change for each of them.
    else if (entity.deleted && operation.remote) put.push({ ...operation, remote: { ...operation.remote, deleted: true } });
  }
  return { ...NOTHING, put };
}
