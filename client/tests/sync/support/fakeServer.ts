import { createHash, randomUUID } from 'node:crypto';
import type {
  AnnotationDto,
  ChangeDto,
  DocumentDto,
  InvitationDto,
  MemberDto,
  OperationResultDto,
  ReplyDto,
  ServerLimits,
  SnapshotDto,
} from '../../../src/api/contract';
import { ANNOTATION_COLORS, LIMITS, type DocumentRole } from '../../../src/domain/model';
import type { Operation } from '../../../src/domain/operations';
import { FakeInvitations, type InvitedDocument } from './fakeInvitations';
import { HttpProblem } from './httpProblem';

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;

export interface ServerUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
}

interface Receipt {
  readonly actorId: string;
  readonly digest: string;
  readonly result: OperationResultDto;
}

interface ServerDocument {
  readonly id: string;
  title: string;
  readonly originalName: string;
  readonly sha256: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly ownerId: string;
  readonly createdAt: string;
  modifiedAt: string;
  publishedAt: string | null;
  readonly publishKey: string;
  latestSequence: number;
  readonly members: Map<string, DocumentRole>;
  readonly annotations: Map<string, AnnotationDto>;
  readonly replies: Map<string, ReplyDto>;
  readonly changes: ChangeDto[];
  readonly receipts: Map<string, Receipt>;
}

export interface FakeRequest {
  readonly method: string;
  /** Path below /api/, without the query. */
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  readonly body: unknown;
}

export type HubMessage =
  | { readonly type: 'change'; readonly documentId: string; readonly sequence: number }
  | { readonly type: 'access'; readonly documentId: string; readonly userId: string };

const LIMITS_BODY: ServerLimits = {
  maxFileBytes: LIMITS.maxFileBytes,
  maxPages: LIMITS.maxPages,
  maxEntitiesPerDocument: LIMITS.maxEntitiesPerDocument,
  maxOperationsPerBatch: LIMITS.maxOperationsPerBatch,
  storageBytesPerUser: 250 * 1024 * 1024,
  documentsPerUser: 20,
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * An in-memory implementation of the HTTP contract, following the server's mutation rules:
 * document-scoped sequences, receipts, revision checks, tombstones and roles. Requests are
 * handled synchronously, which gives each batch the isolation of a database transaction.
 */
export class FakeServer {
  readonly users = new Map<string, ServerUser>();
  readonly documents = new Map<string, ServerDocument>();
  /** Every text that was ever accepted, unlike the change feed, which forgets deleted ones. */
  readonly acceptedTexts = new Set<string>();
  /** For every text that was accepted as an edit, the text it replaced. */
  readonly replacedTexts = new Map<string, string>();
  readonly invitations = new FakeInvitations(() => this.tick());
  private readonly hubListeners = new Set<(message: HubMessage) => void>();
  private time = Date.parse('2026-01-05T09:00:00.000Z');
  private csrfGeneration = 0;
  entityLimit: number = LIMITS.maxEntitiesPerDocument;
  /** Newest changes kept by the server; older ones are left out to provoke a gap. */
  prunedBefore = 0;

  addUser(name: string): ServerUser {
    const user = { id: randomUUID(), username: name, displayName: name[0]!.toUpperCase() + name.slice(1), password: `${name}-password` };
    this.users.set(user.id, user);
    return user;
  }

  /** A published document that exists before the test starts. */
  addDocument(owner: ServerUser, members: readonly (readonly [ServerUser, DocumentRole])[] = []): string {
    const bytes = new TextEncoder().encode(`%PDF-1.7 ${randomUUID()}`);
    const document = this.newDocument(owner.id, randomUUID(), 'Section 4 draft', 'section-4.pdf', bytes);
    document.publishedAt = this.tick();
    for (const [user, role] of members) document.members.set(user.id, role);
    return document.id;
  }

  document(id: string): ServerDocument {
    const document = this.documents.get(id);
    if (!document) throw new Error(`No document ${id}`);
    return document;
  }

  /** Live marks and replies, in a form that can be compared with a client's rows. */
  state(id: string): { annotations: AnnotationDto[]; replies: ReplyDto[] } {
    const document = this.document(id);
    const live = <T extends { id: string; deleted: boolean }>(rows: Map<string, T>): T[] =>
      [...rows.values()].filter((row) => !row.deleted).sort((a, b) => (a.id < b.id ? -1 : 1));
    return { annotations: live(document.annotations), replies: live(document.replies) };
  }

  setRole(documentId: string, user: ServerUser, role: DocumentRole | null): void {
    const { members } = this.document(documentId);
    if (role) members.set(user.id, role);
    else members.delete(user.id);
    this.emit({ type: 'access', documentId, userId: user.id });
  }

  /** Returns the server to an earlier state, like restoring a backup. */
  rewind(documentId: string, sequence: number): void {
    const document = this.document(documentId);
    document.changes.length = sequence;
    document.latestSequence = sequence;
    document.annotations.clear();
    document.replies.clear();
    for (const change of document.changes) {
      if (change.annotation) document.annotations.set(change.annotation.id, change.annotation);
      else document.replies.set(change.reply.id, change.reply);
    }
    for (const [opId, { result }] of document.receipts) {
      if ((result.sequence ?? 0) > sequence) document.receipts.delete(opId);
    }
  }

  /** Makes every antiforgery token handed out so far invalid. */
  expireCsrfTokens(): void {
    this.csrfGeneration += 1;
  }

  onHubMessage(listener: (message: HubMessage) => void): () => void {
    this.hubListeners.add(listener);
    return () => this.hubListeners.delete(listener);
  }

  handle(request: FakeRequest, userId: string | null): { response: Response; userId: string | null } {
    try {
      let nextUserId = userId;
      const body = this.route(request, userId, (id) => {
        nextUserId = id;
      });
      if (body instanceof Response) return { response: body, userId: nextUserId };
      const response = body === undefined ? new Response(null, { status: 204 }) : Response.json(body);
      return { response, userId: nextUserId };
    } catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      const { status, code, errors } = error;
      const problem = { title: 'The request could not be completed.', status, code, detail: null, errors };
      return { response: Response.json(problem, { status }), userId };
    }
  }

  private route(request: FakeRequest, userId: string | null, signInAs: (id: string | null) => void): unknown {
    const { method, path, query, headers } = request;
    const parts = path.split('/');
    if (method !== 'GET' && headers.get('X-CSRF-TOKEN') !== this.csrfToken(userId)) {
      throw new HttpProblem(400, 'csrf_invalid');
    }
    if (parts[0] === 'auth') return this.routeAuth(request, userId, signInAs);

    const user = userId === null ? undefined : this.users.get(userId);
    if (!user) throw new HttpProblem(401, 'not_authenticated');
    if (path === 'documents' && method === 'GET') {
      const own = [...this.documents.values()].filter((document) => document.members.has(user.id));
      return { documents: own.map((document) => this.describe(document, user.id)) };
    }
    if (path === 'documents' && method === 'POST') return this.create(request.body as FormData, user.id);
    if (parts[0] === 'invitations') return this.redeemInvitation(`${method} ${path}`, request.body as { token: string }, user);

    const document = this.documents.get(parts[1] ?? '');
    const role = document?.members.get(user.id);
    if (!document || !role) throw new HttpProblem(404, 'document_unavailable');
    const requireOwner = (): void => {
      if (role !== 'owner') throw new HttpProblem(403, 'not_permitted');
    };
    switch (`${method} ${parts.slice(2).join('/')}`.trim()) {
      case 'GET':
        return this.describe(document, user.id);
      case 'PATCH':
        requireOwner();
        document.title = (request.body as { title: string }).title;
        document.modifiedAt = this.tick();
        this.emit({ type: 'change', documentId: document.id, sequence: document.latestSequence });
        return this.describe(document, user.id);
      case 'DELETE':
        requireOwner();
        if (query.get('onlyIfUnpublished') === 'true' && document.publishedAt) {
          throw new HttpProblem(409, 'already_published');
        }
        this.documents.delete(document.id);
        return undefined;
      case 'POST publish/complete':
        requireOwner();
        document.publishedAt ??= this.tick();
        return this.describe(document, user.id);
      case 'GET members':
        return { members: this.members(document) };
      case 'GET invitations':
        requireOwner();
        return { invitations: this.invitations.list(document.id) };
      case 'POST invitations':
        requireOwner();
        if (!document.publishedAt) throw new HttpProblem(409, 'publication_incomplete');
        return this.invitations.create(document.id, (request.body as { role: InvitationDto['role'] }).role);
      case `DELETE invitations/${parts[3]}`:
        requireOwner();
        this.invitations.revoke(document.id, parts[3]!);
        return undefined;
      case `DELETE members/${parts[3]}`:
        requireOwner();
        this.removeMember(document, parts[3]!);
        return undefined;
      case 'GET file':
        return new Response(document.bytes);
      case 'GET snapshot':
        return this.snapshot(document, user.id);
      case 'GET changes':
        return this.changes(document, Number(query.get('after')), Number(query.get('limit')));
      case 'POST operations':
        return this.operations(document, user, role, (request.body as { operations: Operation[] }).operations);
      default:
        throw new HttpProblem(404, 'not_found');
    }
  }

  private redeemInvitation(route: string, { token }: { token: string }, user: ServerUser): unknown {
    const document = this.documents.get(this.invitations.documentIdOf(token));
    if (!document) throw new HttpProblem(404, 'invitation_invalid');
    const invited: InvitedDocument = {
      id: document.id,
      title: document.title,
      ownerName: this.users.get(document.ownerId)!.displayName,
      members: document.members,
    };
    if (route === 'POST invitations/preview') return this.invitations.preview(token, invited, user.id);
    if (route !== 'POST invitations/accept') throw new HttpProblem(404, 'not_found');
    const alreadyMember = this.invitations.accept(token, invited, user);
    if (!alreadyMember) this.emit({ type: 'access', documentId: document.id, userId: user.id });
    return { document: this.describe(document, user.id), alreadyMember };
  }

  private members(document: ServerDocument): MemberDto[] {
    return [...document.members].map(([userId, role]) => {
      const { username, displayName } = this.users.get(userId)!;
      return { userId, username, displayName, role, joinedAt: document.createdAt };
    });
  }

  private removeMember(document: ServerDocument, userId: string): void {
    if (userId === document.ownerId) throw new HttpProblem(409, 'cannot_remove_owner');
    // Removing somebody who is not a member succeeds, so that a retry is harmless.
    if (document.members.delete(userId)) this.emit({ type: 'access', documentId: document.id, userId });
  }

  private routeAuth(request: FakeRequest, userId: string | null, signInAs: (id: string | null) => void): unknown {
    const session = (user: ServerUser | undefined) => ({
      authenticated: user !== undefined,
      user: user ? { id: user.id, username: user.username, displayName: user.displayName } : null,
      limits: LIMITS_BODY,
    });
    switch (`${request.method} ${request.path}`) {
      case 'GET auth/antiforgery':
        return { token: this.csrfToken(userId), headerName: 'X-CSRF-TOKEN' };
      case 'GET auth/session':
        return session(this.users.get(userId ?? ''));
      case 'POST auth/login': {
        const { username, password } = request.body as { username: string; password: string };
        const user = [...this.users.values()].find((candidate) => candidate.username === username);
        if (user?.password !== password) throw new HttpProblem(401, 'invalid_credentials');
        signInAs(user.id);
        return session(user);
      }
      case 'POST auth/register': {
        const input = request.body as { username: string; displayName: string; password: string };
        if (input.password.length < 10) {
          throw new HttpProblem(400, 'validation_failed', { password: ['Use at least 10 characters.'] });
        }
        if ([...this.users.values()].some(({ username }) => username === input.username)) {
          throw new HttpProblem(409, 'username_taken');
        }
        const user = { id: randomUUID(), ...input };
        this.users.set(user.id, user);
        signInAs(user.id);
        return session(user);
      }
      case 'POST auth/logout':
        signInAs(null);
        return undefined;
      default:
        throw new HttpProblem(404, 'not_found');
    }
  }

  private csrfToken(userId: string | null): string {
    return `csrf-${this.csrfGeneration}-${userId ?? 'anonymous'}`;
  }

  /** Later with every call. */
  private tick(): string {
    this.time += 1;
    return new Date(this.time).toISOString();
  }

  private emit(message: HubMessage): void {
    for (const listener of this.hubListeners) listener(message);
  }

  private newDocument(ownerId: string, publishKey: string, title: string, originalName: string, bytes: Uint8Array<ArrayBuffer>): ServerDocument {
    const createdAt = this.tick();
    const document: ServerDocument = {
      id: randomUUID(),
      title,
      originalName,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes,
      ownerId,
      createdAt,
      modifiedAt: createdAt,
      publishedAt: null,
      publishKey,
      latestSequence: 0,
      members: new Map([[ownerId, 'owner']]),
      annotations: new Map(),
      replies: new Map(),
      changes: [],
      receipts: new Map(),
    };
    this.documents.set(document.id, document);
    return document;
  }

  private create(form: FormData, userId: string): Response {
    const names = [...form.keys()];
    if (names.at(-1) !== 'file' || names.length !== 5) throw new HttpProblem(400, 'validation_failed');
    const text = (name: string): string => String(form.get(name));
    // The fetch wrapper has already replaced the file by its bytes.
    const bytes = new Uint8Array(JSON.parse(text('file')) as number[]);
    const publishKey = text('publishKey');
    const existing = [...this.documents.values()].find(
      (document) => document.ownerId === userId && document.publishKey === publishKey,
    );
    if (existing) {
      if (existing.sha256 !== text('sha256')) throw new HttpProblem(409, 'publish_key_mismatch');
      return Response.json(this.describe(existing, userId), { status: 200 });
    }
    const document = this.newDocument(userId, publishKey, text('title'), text('originalName'), bytes);
    if (document.sha256 !== text('sha256')) {
      this.documents.delete(document.id);
      throw new HttpProblem(422, 'checksum_mismatch');
    }
    return Response.json(this.describe(document, userId), { status: 201 });
  }

  private describe(document: ServerDocument, userId: string): DocumentDto {
    const live = [...document.annotations.values()].filter((annotation) => !annotation.deleted);
    return {
      id: document.id,
      title: document.title,
      originalName: document.originalName,
      sha256: document.sha256,
      sizeBytes: document.bytes.length,
      pageCount: 5,
      ownerId: document.ownerId,
      ownerName: this.users.get(document.ownerId)!.displayName,
      role: document.members.get(userId)!,
      createdAt: document.createdAt,
      modifiedAt: document.modifiedAt,
      publishedAt: document.publishedAt,
      publishKey: document.ownerId === userId ? document.publishKey : null,
      latestSequence: document.latestSequence,
      openThreads: live.filter((annotation) => !annotation.resolved).length,
      resolvedThreads: live.filter((annotation) => annotation.resolved).length,
    };
  }

  private snapshot(document: ServerDocument, userId: string): SnapshotDto {
    return {
      document: this.describe(document, userId),
      annotations: [...document.annotations.values()].filter((row) => !row.deleted),
      replies: [...document.replies.values()].filter((row) => !row.deleted),
      sequence: document.latestSequence,
    };
  }

  private changes(document: ServerDocument, after: number, limit: number): unknown {
    if (after > document.latestSequence) throw new HttpProblem(409, 'cursor_ahead');
    const available = document.changes.filter((change) => change.sequence > Math.max(after, this.prunedBefore));
    const changes = available.slice(0, limit);
    return { changes, latestSequence: document.latestSequence, hasMore: available.length > changes.length };
  }

  private operations(document: ServerDocument, user: ServerUser, role: DocumentRole, operations: Operation[]): unknown {
    if (role === 'viewer') throw new HttpProblem(403, 'read_only_role');
    const opIds = new Set(operations.map((operation) => operation.opId));
    if (operations.length < 1 || operations.length > 100 || opIds.size !== operations.length) {
      throw new HttpProblem(400, 'invalid_batch');
    }
    const before = document.latestSequence;
    // One time for the whole batch, so marks created together can only be told apart by their IDs.
    const now = this.tick();
    const results = operations.map((operation) => this.operation(document, user, role, operation, now));
    if (document.latestSequence > before) {
      this.emit({ type: 'change', documentId: document.id, sequence: document.latestSequence });
    }
    return { results, latestSequence: document.latestSequence };
  }

  private operation(document: ServerDocument, user: ServerUser, role: DocumentRole, operation: Operation, now: string): OperationResultDto {
    const { opId, type, entityId, expectedRevision, payload } = operation;
    const digest = canonicalJson({ type, entityId, expectedRevision, payload });
    const receipt = document.receipts.get(opId);
    if (receipt) {
      if (receipt.actorId !== user.id || receipt.digest !== digest) return refusal(opId, 'rejected', 'op_id_reused');
      const current = receipt.result.current && this.current(document, entityId);
      return { ...receipt.result, current, replayed: true };
    }
    const result = this.apply(document, user, role, operation, now);
    document.receipts.set(opId, { actorId: user.id, digest, result });
    return result;
  }

  private current(document: ServerDocument, entityId: string): OperationResultDto['current'] {
    const annotation = document.annotations.get(entityId);
    if (annotation) return { entityType: 'annotation', annotation, reply: null };
    const reply = document.replies.get(entityId);
    return reply ? { entityType: 'reply', annotation: null, reply } : null;
  }

  private apply(document: ServerDocument, user: ServerUser, role: DocumentRole, operation: Operation, now: string): OperationResultDto {
    const { opId, entityId, expectedRevision } = operation;
    const reject = (code: NonNullable<OperationResultDto['code']>) => refusal(opId, 'rejected', code);
    const known = this.current(document, entityId);

    if (operation.type === 'annotation.create' || operation.type === 'reply.create') {
      if (known) return reject('entity_exists');
      const live = this.state(document.id);
      if (live.annotations.length + live.replies.length >= this.entityLimit) return reject('entity_limit_reached');
      const authorship = { authorId: user.id, authorName: user.displayName, createdAt: now, updatedAt: now, revision: 1, deleted: false };
      if (operation.type === 'annotation.create') {
        if (expectedRevision !== 0 || !isValidMark(operation.payload)) return reject('invalid_payload');
        const annotation = { ...operation.payload, ...authorship, id: entityId, resolved: false } as unknown as AnnotationDto;
        return this.accept(document, opId, annotation, now);
      }
      const { annotationId, body } = operation.payload;
      const parent = document.annotations.get(annotationId);
      if (!parent) return reject('parent_not_found');
      if (parent.deleted) return reject('parent_deleted');
      if (body.trim() === '' || body.length > LIMITS.maxBodyLength) return reject('invalid_payload');
      return this.accept(document, opId, { ...authorship, id: entityId, annotationId, body }, now);
    }

    const isReply = operation.type.startsWith('reply.');
    const entity = known && (isReply ? known.reply : known.annotation);
    if (!known || !entity) return reject('entity_not_found');
    if (entity.deleted) return { ...refusal(opId, 'conflict', 'entity_deleted'), current: known };
    const authorOnly = operation.type === 'annotation.update' || operation.type === 'reply.update';
    if (entity.authorId !== user.id && (authorOnly || role !== 'owner')) return reject('not_permitted');
    if (entity.revision !== expectedRevision) return { ...refusal(opId, 'conflict', 'stale_revision'), current: known };

    const next = { ...entity, ...operation.payload, updatedAt: now, revision: entity.revision + 1 };
    if (operation.type === 'annotation.delete' || operation.type === 'reply.delete') {
      return this.accept(document, opId, tombstone(next), now);
    }
    if (next.body !== entity.body) this.replacedTexts.set(next.body, entity.body);
    return this.accept(document, opId, next, now);
  }

  private accept(document: ServerDocument, opId: string, entity: AnnotationDto | ReplyDto, at: string): OperationResultDto {
    const sequence = document.latestSequence + 1;
    document.latestSequence = sequence;
    document.modifiedAt = at;
    this.acceptedTexts.add(entity.body);
    if (entity.deleted) this.blankHistory(document, entity.id);
    if ('kind' in entity) {
      document.annotations.set(entity.id, entity);
      document.changes.push({ sequence, opId, entityType: 'annotation', annotation: entity, reply: null, at });
      if (entity.deleted) {
        for (const reply of document.replies.values()) {
          if (reply.annotationId !== entity.id) continue;
          document.replies.set(reply.id, tombstone(reply));
          this.blankHistory(document, reply.id);
        }
      }
    } else {
      document.replies.set(entity.id, entity);
      document.changes.push({ sequence, opId, entityType: 'reply', annotation: null, reply: entity, at });
    }
    return {
      opId, status: 'accepted', sequence, revision: entity.revision,
      code: null, message: null, current: null, replayed: false,
    };
  }

  private blankHistory(document: ServerDocument, entityId: string): void {
    document.changes.forEach((change, index) => {
      if (change.entityType === 'annotation' && change.annotation.id === entityId) {
        document.changes[index] = { ...change, annotation: { ...change.annotation, body: '', quote: null } };
      } else if (change.entityType === 'reply' && change.reply.id === entityId) {
        document.changes[index] = { ...change, reply: { ...change.reply, body: '' } };
      }
    });
  }
}

function tombstone<T extends AnnotationDto | ReplyDto>(entity: T): T {
  return 'kind' in entity ? { ...entity, body: '', quote: null, deleted: true } : { ...entity, body: '', deleted: true };
}

function refusal(
  opId: string,
  status: 'conflict' | 'rejected',
  code: NonNullable<OperationResultDto['code']>,
): OperationResultDto {
  return { opId, status, sequence: null, revision: null, code, message: `Refused: ${code}`, current: null, replayed: false };
}

function isValidMark(payload: Extract<Operation, { type: 'annotation.create' }>['payload']): boolean {
  const { quads } = payload.kind === 'highlight' ? payload.geometry : { quads: [] };
  const numbers =
    payload.kind === 'highlight' ? quads.flat() : payload.kind === 'area' ? [...payload.geometry.quad] : [...payload.geometry.point];
  const onPage = numbers.every((value, index) => value >= -1 && value <= (index % 2 === 0 ? PAGE_WIDTH : PAGE_HEIGHT) + 1);
  return onPage && ANNOTATION_COLORS.includes(payload.color) && payload.body.length <= LIMITS.maxBodyLength;
}
