import type { Annotation, Reply } from '../domain/model';
import type { OperationBody } from '../domain/operations';
import type { OutboxRecord } from '../storage/records';

/** The parts of an operation that decide what it does to a mark or reply. */
export type Effect = OperationBody &
  Pick<OutboxRecord, 'entityId' | 'createdAt' | 'editedAt'>;

export interface Author {
  readonly userId: string | null;
  readonly displayName: string;
}

/**
 * The mark as it looks after one operation; null when it does not exist.
 *
 * Nothing except a create brings a missing mark into existence: an edit that was made
 * before somebody else's deletion arrived must not make the mark reappear.
 */
export function applyToAnnotation(current: Annotation | null, effect: Effect, author: Author): Annotation | null {
  switch (effect.type) {
    case 'annotation.create':
      // A snapshot can already contain the mark while the receipt for its creation is missing.
      return (
        current ?? {
          ...effect.payload,
          id: effect.entityId,
          resolved: false,
          authorId: author.userId,
          authorName: author.displayName,
          createdAt: effect.createdAt,
          updatedAt: effect.editedAt,
          revision: 0,
          deleted: false,
        }
      );
    case 'annotation.update':
      return current && { ...current, ...effect.payload, updatedAt: effect.editedAt };
    case 'annotation.setResolved':
      return current && { ...current, resolved: effect.payload.resolved, updatedAt: effect.editedAt };
    case 'annotation.delete':
      return null;
    default:
      return current;
  }
}

/** The reply as it looks after one operation; null when it does not exist. */
export function applyToReply(current: Reply | null, effect: Effect, author: Author): Reply | null {
  switch (effect.type) {
    case 'reply.create':
      return (
        current ?? {
          id: effect.entityId,
          annotationId: effect.payload.annotationId,
          body: effect.payload.body,
          authorId: author.userId,
          authorName: author.displayName,
          createdAt: effect.createdAt,
          updatedAt: effect.editedAt,
          revision: 0,
          deleted: false,
        }
      );
    case 'reply.update':
      return current && { ...current, body: effect.payload.body, updatedAt: effect.editedAt };
    case 'reply.delete':
      return null;
    default:
      return current;
  }
}

export function isAnnotation(entity: Annotation | Reply): entity is Annotation {
  return 'kind' in entity;
}

export function isReplyOperation(operation: { readonly type: OperationBody['type'] }): boolean {
  return operation.type.startsWith('reply.');
}
