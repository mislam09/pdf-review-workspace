import { ANNOTATION_COLORS } from '../domain/model';
import { z } from './zod';

/**
 * Version 1 of the HTTP contract. These schemas validate every response at runtime.
 * The JSON samples in /contracts/v1 are parsed by both this file's tests and the
 * server's tests, so a change on one side that the other does not know about fails CI.
 */

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const timestamp = z.iso.datetime({ offset: true });
const finite = z.number().finite();
const quad = z.tuple([finite, finite, finite, finite, finite, finite, finite, finite]);
const color = z.enum(ANNOTATION_COLORS);
export const roleSchema = z.enum(['owner', 'reviewer', 'viewer']);

const annotationBase = {
  id: uuid,
  pageIndex: z.number().int().min(0),
  color,
  body: z.string(),
  quote: z.string().nullable(),
  resolved: z.boolean(),
  authorId: uuid,
  authorName: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  revision: z.number().int().min(1),
  deleted: z.boolean(),
};

export const annotationSchema = z.discriminatedUnion('kind', [
  z.object({ ...annotationBase, kind: z.literal('highlight'), geometry: z.object({ quads: z.array(quad) }) }),
  z.object({ ...annotationBase, kind: z.literal('area'), geometry: z.object({ quad }) }),
  z.object({ ...annotationBase, kind: z.literal('note'), geometry: z.object({ point: z.tuple([finite, finite]) }) }),
]);

export const replySchema = z.object({
  id: uuid,
  annotationId: uuid,
  body: z.string(),
  authorId: uuid,
  authorName: z.string(),
  createdAt: timestamp,
  updatedAt: timestamp,
  revision: z.number().int().min(1),
  deleted: z.boolean(),
});

export const documentSchema = z.object({
  id: uuid,
  title: z.string(),
  originalName: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
  pageCount: z.number().int().positive(),
  ownerId: uuid,
  ownerName: z.string(),
  role: roleSchema,
  createdAt: timestamp,
  /** Last change to the review data or title. */
  modifiedAt: timestamp,
  /** Null while the owner's client is still transferring the initial review data. */
  publishedAt: timestamp.nullable(),
  /** The owner's local document ID used to make publishing retryable; null for other members. */
  publishKey: uuid.nullable(),
  latestSequence: z.number().int().min(0),
  openThreads: z.number().int().min(0),
  resolvedThreads: z.number().int().min(0),
});

export const documentListSchema = z.object({ documents: z.array(documentSchema) });

export const userSchema = z.object({ id: uuid, username: z.string(), displayName: z.string() });

export const limitsSchema = z.object({
  maxFileBytes: z.number().int().positive(),
  maxPages: z.number().int().positive(),
  maxEntitiesPerDocument: z.number().int().positive(),
  maxOperationsPerBatch: z.number().int().positive(),
  storageBytesPerUser: z.number().int().positive(),
  documentsPerUser: z.number().int().positive(),
});

export const sessionSchema = z.object({
  authenticated: z.boolean(),
  user: userSchema.nullable(),
  limits: limitsSchema,
});

export const antiforgerySchema = z.object({ token: z.string().min(1), headerName: z.string().min(1) });

export const snapshotSchema = z.object({
  document: documentSchema,
  /** Live marks only. Deleted marks and replies are omitted. */
  annotations: z.array(annotationSchema),
  replies: z.array(replySchema),
  /** The snapshot includes every change up to and including this sequence. */
  sequence: z.number().int().min(0),
});

export const changeSchema = z.discriminatedUnion('entityType', [
  z.object({
    sequence: z.number().int().min(1),
    opId: uuid,
    entityType: z.literal('annotation'),
    annotation: annotationSchema,
    reply: z.null(),
    at: timestamp,
  }),
  z.object({
    sequence: z.number().int().min(1),
    opId: uuid,
    entityType: z.literal('reply'),
    annotation: z.null(),
    reply: replySchema,
    at: timestamp,
  }),
]);

export const changesSchema = z.object({
  changes: z.array(changeSchema),
  latestSequence: z.number().int().min(0),
  hasMore: z.boolean(),
});

export const operationResultSchema = z.object({
  opId: uuid,
  status: z.enum(['accepted', 'conflict', 'rejected']),
  /** Sequence assigned to an accepted operation, otherwise null. */
  sequence: z.number().int().min(1).nullable(),
  /** Revision of the entity after an accepted operation, otherwise null. */
  revision: z.number().int().min(1).nullable(),
  code: z
    .enum([
      'stale_revision',
      'entity_deleted',
      'parent_deleted',
      'parent_not_found',
      'entity_not_found',
      'entity_exists',
      'not_permitted',
      'invalid_payload',
      'entity_limit_reached',
      'op_id_reused',
    ])
    .nullable(),
  message: z.string().nullable(),
  /** Authoritative state for a conflict (possibly a tombstone); null otherwise. */
  current: z
    .discriminatedUnion('entityType', [
      z.object({ entityType: z.literal('annotation'), annotation: annotationSchema, reply: z.null() }),
      z.object({ entityType: z.literal('reply'), annotation: z.null(), reply: replySchema }),
    ])
    .nullable(),
  /** True when this is the stored outcome of an earlier delivery of the same operation. */
  replayed: z.boolean(),
});

export const operationsResponseSchema = z.object({
  results: z.array(operationResultSchema),
  latestSequence: z.number().int().min(0),
});

export const memberSchema = z.object({
  userId: uuid,
  username: z.string(),
  displayName: z.string(),
  role: roleSchema,
  joinedAt: timestamp,
});
export const membersSchema = z.object({ members: z.array(memberSchema) });

export const invitationSchema = z.object({
  id: uuid,
  role: z.enum(['reviewer', 'viewer']),
  status: z.enum(['pending', 'accepted', 'revoked', 'expired']),
  createdAt: timestamp,
  expiresAt: timestamp,
  acceptedByName: z.string().nullable(),
});
export const invitationsSchema = z.object({ invitations: z.array(invitationSchema) });
export const invitationCreatedSchema = z.object({ invitation: invitationSchema, token: z.string().min(32) });
export const invitationPreviewSchema = z.object({
  documentId: uuid.nullable(),
  documentTitle: z.string(),
  ownerName: z.string(),
  role: z.enum(['reviewer', 'viewer']),
  expiresAt: timestamp,
  alreadyMember: z.boolean(),
});
export const invitationAcceptedSchema = z.object({ document: documentSchema, alreadyMember: z.boolean() });

/** RFC 9457 problem details with a stable machine-readable code. */
export const problemSchema = z.object({
  title: z.string().optional(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string().optional().nullable(),
  errors: z.record(z.string(), z.array(z.string())).optional(),
});

export type AnnotationDto = z.infer<typeof annotationSchema>;
export type ReplyDto = z.infer<typeof replySchema>;
export type DocumentDto = z.infer<typeof documentSchema>;
export type UserDto = z.infer<typeof userSchema>;
export type ServerLimits = z.infer<typeof limitsSchema>;
export type SessionDto = z.infer<typeof sessionSchema>;
export type SnapshotDto = z.infer<typeof snapshotSchema>;
export type ChangeDto = z.infer<typeof changeSchema>;
export type ChangesDto = z.infer<typeof changesSchema>;
export type OperationResultDto = z.infer<typeof operationResultSchema>;
export type OperationsResponseDto = z.infer<typeof operationsResponseSchema>;
export type MemberDto = z.infer<typeof memberSchema>;
export type InvitationDto = z.infer<typeof invitationSchema>;
export type InvitationPreviewDto = z.infer<typeof invitationPreviewSchema>;
export type ProblemDto = z.infer<typeof problemSchema>;
