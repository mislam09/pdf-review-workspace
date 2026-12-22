import type { Annotation, AnnotationShape, Reply } from '../domain/model';
import type { OutboxRecord } from '../storage/records';
import { applyToAnnotation, applyToReply, isAnnotation, isReplyOperation, type Author } from './effects';
import {
  canWrite,
  isAuthor,
  markPermissions,
  replyPermissions,
  type MarkPermissions,
  type ReplyPermissions,
  type Viewer,
} from './permissions';

export interface VisibleReply {
  readonly id: string;
  readonly body: string;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Includes edits the server has not confirmed yet. */
  readonly pending: boolean;
  readonly isMine: boolean;
  /** An edit of this reply is listed under "Changes need attention". */
  readonly needsAttention: boolean;
  /**
   * Newest version the user can have seen. Pass this value back when saving an edit, as it was
   * when the form was opened. It stays behind the server's while an unsent edit covers a newer version.
   */
  readonly revision: number;
  readonly permissions: ReplyPermissions;
}

export type VisibleMark = AnnotationShape & {
  readonly id: string;
  /** 1-based position used in the sidebar, on the page and in exports. */
  readonly number: number;
  readonly pageIndex: number;
  readonly color: Annotation['color'];
  readonly body: string;
  readonly quote: string | null;
  readonly resolved: boolean;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly pending: boolean;
  readonly isMine: boolean;
  readonly needsAttention: boolean;
  readonly revision: number;
  readonly permissions: MarkPermissions;
  readonly replies: readonly VisibleReply[];
};

export interface AttentionOptions {
  /** Drop my change and keep what the server has. */
  readonly keepServer: boolean;
  /** Send my version again, on top of the server version shown next to it. */
  readonly reapply: boolean;
  /** Create a new mark or reply from my version, because the original was deleted. */
  readonly restoreAsNew: boolean;
  /** Send a rejected change again unmodified. */
  readonly retry: boolean;
  /** Drop my change; there is no server version to keep. */
  readonly discard: boolean;
}

export interface AttentionItem {
  readonly kind: 'conflict' | 'rejected';
  readonly entityType: 'annotation' | 'reply';
  /** The operation the server did not accept. Its `opId` identifies this item. */
  readonly op: OutboxRecord;
  /** My intended result including later edits; null when I wanted to delete it. */
  readonly mine: Annotation | Reply | null;
  /** Newest known server version; a tombstone if deleted, null if the server never had it. */
  readonly remote: Annotation | Reply | null;
  /** Later operations that cannot be sent until this one is settled. */
  readonly dependents: readonly OutboxRecord[];
  /** Page to show for this item, when known. */
  readonly pageIndex: number | null;
  readonly options: AttentionOptions;
}

export interface Projection {
  readonly marks: readonly VisibleMark[];
  readonly attention: readonly AttentionItem[];
}

export interface ProjectionInput {
  readonly viewer: Viewer;
  readonly annotations: readonly Annotation[];
  readonly replies: readonly Reply[];
  /** Outbox of this document in the order the edits were made. */
  readonly operations: readonly OutboxRecord[];
}

interface Projected<T> {
  readonly entity: T;
  readonly pending: boolean;
  readonly blocked: boolean;
  /** Newest version the user can have seen: an unsent edit covers whatever arrives beneath it. */
  readonly seenRevision: number;
}

type ApplyEffect<T> = (current: T | null, effect: OutboxRecord, author: Author) => T | null;

export function isBlocked(operation: OutboxRecord): boolean {
  return operation.state === 'conflict' || operation.state === 'rejected';
}

/** Page order, then age. Every numbered view of a document sorts with this function. */
export function compareMarks(
  a: Pick<Annotation, 'pageIndex' | 'createdAt' | 'id'>,
  b: Pick<Annotation, 'pageIndex' | 'createdAt' | 'id'>,
): number {
  return a.pageIndex - b.pageIndex || compareAge(a, b);
}

export function compareAge(
  a: Pick<Annotation, 'createdAt' | 'id'>,
  b: Pick<Annotation, 'createdAt' | 'id'>,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function groupBy(
  operations: readonly OutboxRecord[],
  keyOf: (operation: OutboxRecord) => string,
): Map<string, OutboxRecord[]> {
  const groups = new Map<string, OutboxRecord[]>();
  for (const operation of operations) {
    const key = keyOf(operation);
    const group = groups.get(key);
    if (group) group.push(operation);
    else groups.set(key, [operation]);
  }
  return groups;
}

const entityOf = (operation: OutboxRecord): string => operation.entityId;

/** Plays each entity's outbox over its canonical state, stopping at the first refused operation. */
function projectEntities<T extends Annotation | Reply>(
  canonical: readonly T[],
  chains: ReadonlyMap<string, readonly OutboxRecord[]>,
  apply: ApplyEffect<T>,
  author: Author,
): Map<string, Projected<T>> {
  const visible = new Map<string, Projected<T>>();
  for (const entity of canonical) {
    visible.set(entity.id, { entity, pending: false, blocked: false, seenRevision: entity.revision });
  }
  for (const [entityId, chain] of chains) {
    let entity = visible.get(entityId)?.entity ?? null;
    let pending = false;
    let blocked = false;
    let coveredFrom: number | null = null;
    for (const operation of chain) {
      if (isBlocked(operation)) {
        blocked = true;
        break;
      }
      entity = apply(entity, operation, author);
      if (operation.state === 'acked') continue;
      pending = true;
      coveredFrom ??= operation.baseRevision;
    }
    if (entity === null) visible.delete(entityId);
    else {
      const seenRevision = Math.min(entity.revision, coveredFrom ?? entity.revision);
      visible.set(entityId, { entity, pending, blocked, seenRevision });
    }
  }
  return visible;
}

/** One mark or reply as currently shown, for an entity without refused operations. */
export function currentEntity(
  canonical: Annotation | Reply | null,
  chain: readonly OutboxRecord[],
  author: Author,
): Annotation | Reply | null {
  return chain.reduce<Annotation | Reply | null>((entity, operation) => {
    if (isReplyOperation(operation)) return applyToReply(entity && !isAnnotation(entity) ? entity : null, operation, author);
    return applyToAnnotation(entity && isAnnotation(entity) ? entity : null, operation, author);
  }, canonical);
}

/** What the author ends up with if a refused operation and the edits after it all took effect. */
export function draftOf(chain: readonly OutboxRecord[], author: Author): Annotation | Reply | null {
  return currentEntity(chain[0]?.base ?? null, chain, author);
}

/** Rejections that a second attempt can get past once circumstances change. */
const RETRYABLE_CODES: ReadonlySet<string | null> = new Set([
  'not_permitted',
  'entity_limit_reached',
  'op_id_reused',
]);

/** Rejections that mean the entity cannot be used under its current ID. */
const NEEDS_NEW_ID_CODES: ReadonlySet<string | null> = new Set(['entity_exists', 'entity_not_found']);

function permits(viewer: Viewer, chain: readonly OutboxRecord[], authorId: string | null): boolean {
  const permissions = markPermissions(viewer, authorId);
  return chain.every((operation) => {
    switch (operation.type) {
      case 'annotation.create':
      case 'reply.create':
        return canWrite(viewer);
      case 'annotation.update':
      case 'reply.update':
        return permissions.edit;
      default:
        return permissions.delete;
    }
  });
}

function optionsFor(
  viewer: Viewer,
  chain: readonly OutboxRecord[],
  mine: Annotation | Reply | null,
  remote: Annotation | Reply | null,
  parentIsVisible: boolean,
): AttentionOptions {
  const [op] = chain;
  const none = { keepServer: false, reapply: false, restoreAsNew: false, retry: false, discard: false };
  if (!op) return none;
  // Restoring makes me the author, so it is only offered for text that was mine already.
  const restorable = canWrite(viewer) && mine !== null && isAuthor(viewer, mine.authorId) && parentIsVisible;
  if (op.state === 'conflict') {
    if (remote === null || remote.deleted) return { ...none, discard: true, restoreAsNew: restorable };
    return { ...none, keepServer: true, reapply: permits(viewer, chain, remote.authorId) };
  }
  const authorId = remote ? remote.authorId : viewer.userId;
  return {
    ...none,
    discard: true,
    retry: RETRYABLE_CODES.has(op.code) && parentIsVisible && permits(viewer, chain, authorId),
    restoreAsNew: NEEDS_NEW_ID_CODES.has(op.code) && restorable,
  };
}

/**
 * Combines the last acknowledged server state with the local outbox into what the user sees.
 * Refused changes are left out of the document and returned separately, so that neither the
 * page nor an export ever shows them as current.
 */
export function project(input: ProjectionInput): Projection {
  const { viewer } = input;
  const author: Author = viewer;
  const markChains = groupBy(input.operations.filter((operation) => !isReplyOperation(operation)), entityOf);
  const replyChains = groupBy(input.operations.filter(isReplyOperation), entityOf);

  const marks = projectEntities(input.annotations, markChains, applyToAnnotation, author);
  const replies = projectEntities(input.replies, replyChains, applyToReply, author);

  const threads = new Map<string, VisibleReply[]>();
  const orderedReplies = [...replies.values()].sort((a, b) => compareAge(a.entity, b.entity));
  for (const { entity, pending, blocked, seenRevision } of orderedReplies) {
    if (!marks.has(entity.annotationId)) continue;
    const thread = threads.get(entity.annotationId) ?? [];
    threads.set(entity.annotationId, thread);
    const permissions = replyPermissions(viewer, entity.authorId);
    thread.push({
      id: entity.id,
      body: entity.body,
      authorName: entity.authorName,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
      pending,
      isMine: isAuthor(viewer, entity.authorId),
      needsAttention: blocked,
      revision: seenRevision,
      permissions: blocked ? { edit: false, delete: false } : permissions,
    });
  }

  const visibleMarks = [...marks.values()]
    .sort((a, b) => compareMarks(a.entity, b.entity))
    .map(({ entity, pending, blocked, seenRevision }, index): VisibleMark => {
      const { authorId, deleted: _deleted, ...shown } = entity;
      const permissions = markPermissions(viewer, authorId);
      return {
        ...shown,
        revision: seenRevision,
        number: index + 1,
        pending,
        isMine: isAuthor(viewer, authorId),
        needsAttention: blocked,
        // Editing on top of an unsettled conflict would build a third version of the text.
        permissions: blocked ? { ...permissions, edit: false, delete: false, resolve: false } : permissions,
        replies: threads.get(entity.id) ?? [],
      };
    });

  return { marks: visibleMarks, attention: collectAttention(input, marks, markChains, replyChains) };
}

function collectAttention(
  input: ProjectionInput,
  visibleMarks: ReadonlyMap<string, Projected<Annotation>>,
  markChains: ReadonlyMap<string, readonly OutboxRecord[]>,
  replyChains: ReadonlyMap<string, readonly OutboxRecord[]>,
): AttentionItem[] {
  const canonical = new Map<string, Annotation | Reply>();
  for (const entity of input.annotations) canonical.set(entity.id, entity);
  for (const entity of input.replies) canonical.set(entity.id, entity);

  const repliesTo = groupBy(input.operations.filter(isReplyOperation), (operation) => operation.parentId ?? '');
  const items: AttentionItem[] = [];
  for (const [entityId, operations] of [...markChains, ...replyChains]) {
    const start = operations.findIndex(isBlocked);
    const op = operations[start];
    if (!op) continue;
    const chain = operations.slice(start);
    const mine = draftOf(chain, input.viewer);
    const remote = op.remote ?? canonical.get(entityId) ?? null;
    const isReply = isReplyOperation(op);
    const parent = isReply ? visibleMarks.get(op.parentId ?? '')?.entity : undefined;
    const repliesBelow = op.type === 'annotation.create' ? (repliesTo.get(entityId) ?? []) : [];
    const shape = mine ?? remote ?? op.base;
    items.push({
      kind: op.state === 'conflict' ? 'conflict' : 'rejected',
      entityType: isReply ? 'reply' : 'annotation',
      op,
      mine,
      remote,
      dependents: [...chain.slice(1), ...repliesBelow],
      pageIndex: isReply ? (parent?.pageIndex ?? null) : shape && isAnnotation(shape) ? shape.pageIndex : null,
      options: optionsFor(input.viewer, chain, mine, remote, !isReply || parent !== undefined),
    });
  }
  return items.sort((a, b) => a.op.seq - b.op.seq);
}
