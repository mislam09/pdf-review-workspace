import {
  ANNOTATION_COLORS,
  LIMITS,
  type Annotation,
  type AnnotationColor,
  type AnnotationShape,
  type Quad,
} from '../domain/model';
import { discard, resolveConflict, retry, type ConflictChoice } from '../sync/outbox';
import type { Edit } from '../sync/outboxPlan';
import { project, type VisibleMark, type VisibleReply } from '../sync/project';
import { CommandError } from './commandError';
import type { DocumentScope } from './documentScope';
import { publishingError, type ProfileStore } from './profileStore';
import { toAnnotation, toReply, type DocumentRecord } from './records';

export type NewMark = AnnotationShape & Pick<Annotation, 'pageIndex' | 'color' | 'body' | 'quote'>;

export interface MarkChange {
  readonly color?: AnnotationColor;
  readonly body?: string;
}

interface OpenDocument {
  readonly scope: DocumentScope;
  readonly document: DocumentRecord;
}

/**
 * Every change a user can make to review data, for local and shared documents alike.
 *
 * Each method checks the same permissions as the server, writes in one transaction and
 * resolves only after that transaction has committed, so the UI may then say "saved".
 * Refusals are thrown as CommandError and leave everything as it was.
 *
 * `seenRevision` is the `revision` of the mark or reply as it was on screen when the user
 * started the edit, not when they saved it. It is what lets the server notice that somebody
 * else changed the text while the form was open.
 */
export class ReviewCommands {
  constructor(private readonly store: ProfileStore) {}

  /** Returns the ID of the new mark. */
  async createMark(documentId: string, input: NewMark): Promise<string> {
    const entityId = this.store.environment.newId();
    const payload = validMark(input);
    await this.run(documentId, async (open) => {
      await requireRoom(open.scope);
      await this.apply(open, { type: 'annotation.create', entityId, parentId: null, payload }, 0);
    });
    return entityId;
  }

  async updateMark(documentId: string, markId: string, change: MarkChange, seenRevision: number): Promise<void> {
    await this.run(documentId, async (open) => {
      const mark = await this.requireMark(open, markId);
      requirePermission(mark, 'edit', 'Only the author can edit this mark.');
      const payload = { color: validColor(change.color ?? mark.color), body: validBody(change.body ?? mark.body) };
      if (payload.color === mark.color && payload.body === mark.body) return;
      await this.apply(open, { type: 'annotation.update', entityId: markId, parentId: null, payload }, seenRevision);
    });
  }

  async setResolved(documentId: string, markId: string, resolved: boolean, seenRevision: number): Promise<void> {
    await this.run(documentId, async (open) => {
      const mark = await this.requireMark(open, markId);
      requirePermission(mark, 'resolve', 'Only the author or the document owner can resolve this discussion.');
      if (mark.resolved === resolved) return;
      const payload = { resolved };
      await this.apply(open, { type: 'annotation.setResolved', entityId: markId, parentId: null, payload }, seenRevision);
    });
  }

  /** Deletes the mark together with its replies. */
  async deleteMark(documentId: string, markId: string, seenRevision: number): Promise<void> {
    await this.run(documentId, async (open) => {
      const mark = await this.requireMark(open, markId);
      requirePermission(mark, 'delete', 'Only the author or the document owner can delete this mark.');
      await this.apply(open, { type: 'annotation.delete', entityId: markId, parentId: null, payload: {} }, seenRevision);
    });
  }

  /** Returns the ID of the new reply. */
  async createReply(documentId: string, markId: string, body: string): Promise<string> {
    const entityId = this.store.environment.newId();
    const payload = { annotationId: markId, body: validReplyBody(body) };
    await this.run(documentId, async (open) => {
      const mark = await this.requireMark(open, markId);
      if (!mark.permissions.reply) throw notPermitted('You cannot reply in this document.');
      await requireRoom(open.scope);
      await this.apply(open, { type: 'reply.create', entityId, parentId: markId, payload }, 0);
    });
    return entityId;
  }

  async updateReply(documentId: string, replyId: string, body: string, seenRevision: number): Promise<void> {
    const payload = { body: validReplyBody(body) };
    await this.run(documentId, async (open) => {
      const { reply, markId } = await this.requireReply(open, replyId);
      requirePermission(reply, 'edit', 'Only the author can edit this reply.');
      if (reply.body === payload.body) return;
      await this.apply(open, { type: 'reply.update', entityId: replyId, parentId: markId, payload }, seenRevision);
    });
  }

  async deleteReply(documentId: string, replyId: string, seenRevision: number): Promise<void> {
    await this.run(documentId, async (open) => {
      const { reply, markId } = await this.requireReply(open, replyId);
      requirePermission(reply, 'delete', 'Only the author or the document owner can delete this reply.');
      await this.apply(open, { type: 'reply.delete', entityId: replyId, parentId: markId, payload: {} }, seenRevision);
    });
  }

  /**
   * Settles a conflict listed under "Changes need attention". `opId` is `item.op.opId` and
   * `seenRemoteRevision` is `item.remote?.revision ?? null` of the item the user looked at.
   * Returns the new ID for 'restoreAsNew', otherwise null.
   */
  async resolveConflict(
    documentId: string,
    opId: string,
    choice: ConflictChoice,
    seenRemoteRevision: number | null,
  ): Promise<string | null> {
    const settlement = await this.settlement(documentId, opId);
    const scope = this.store.scope(documentId);
    const newId = await resolveConflict(scope, { ...settlement, seenRemoteRevision }, choice);
    this.store.notifySharedEdit(documentId);
    return newId;
  }

  async retryRejected(documentId: string, opId: string): Promise<void> {
    await retry(this.store.scope(documentId), await this.settlement(documentId, opId));
    this.store.notifySharedEdit(documentId);
  }

  /** Gives up a refused change and the edits made on top of it. */
  async discardRefused(documentId: string, opId: string): Promise<void> {
    await discard(this.store.scope(documentId), await this.settlement(documentId, opId));
    this.store.notifySharedEdit(documentId);
  }

  /**
   * Gives up every change of a shared document that the server has not accepted, for example
   * after the role was reduced to viewer. Changes that did arrive come back with the next pull.
   */
  async discardUnsynchronized(documentId: string): Promise<void> {
    const scope = this.store.scope(documentId);
    await scope.transact(async () => {
      const document = await scope.requireDocument();
      if (document.publish) throw publishingError();
      const lost = (await scope.operations()).filter((operation) => operation.state !== 'acked');
      await scope.deleteOperations(lost.map((operation) => operation.seq));
    });
  }

  private async settlement(documentId: string, opId: string) {
    const document = await this.store.getDocument(documentId);
    if (!document) throw new CommandError('not_found', 'This document is not stored on this device any more.');
    return { viewer: this.store.viewerOf(document), opId, stamp: this.store.stamp(documentId) };
  }

  private async run(documentId: string, work: (open: OpenDocument) => Promise<void>): Promise<void> {
    const scope = this.store.scope(documentId);
    const document = await scope.transact(async () => {
      const current = await scope.requireDocument();
      requireEditable(current);
      await work({ scope, document: current });
      return current;
    });
    if (document.mode === 'shared') this.store.notifySharedEdit(documentId);
  }

  private apply({ scope, document }: OpenDocument, edit: Edit, seenRevision: number): Promise<void> {
    return this.store.applyMutation(scope, document, edit, seenRevision);
  }

  /** One thread as the UI shows it, so that permissions and visibility follow the same rules. */
  private async thread({ scope, document }: OpenDocument, markId: string): Promise<VisibleMark | undefined> {
    const mark = await scope.annotation(markId);
    const { marks } = project({
      viewer: this.store.viewerOf(document),
      annotations: mark ? [toAnnotation(mark)] : [],
      replies: (await scope.repliesTo(markId)).map(toReply),
      operations: document.mode === 'shared' ? await scope.operationsAround(markId) : [],
    });
    return marks[0];
  }

  private async requireMark(open: OpenDocument, markId: string): Promise<VisibleMark> {
    const mark = await this.thread(open, markId);
    if (!mark) throw new CommandError('not_found', 'This mark was deleted.');
    return mark;
  }

  private async requireReply(open: OpenDocument, replyId: string): Promise<{ reply: VisibleReply; markId: string }> {
    const stored = await open.scope.reply(replyId);
    const markId = stored?.annotationId ?? (await open.scope.operationsAround(replyId))[0]?.parentId;
    const reply = markId ? (await this.thread(open, markId))?.replies.find(({ id }) => id === replyId) : undefined;
    if (!markId || !reply) throw new CommandError('not_found', 'This reply was deleted.');
    return { reply, markId };
  }
}

function notPermitted(message: string): CommandError {
  return new CommandError('not_permitted', message);
}

function requirePermission<K extends string>(
  target: { readonly needsAttention: boolean; readonly permissions: Readonly<Record<K, boolean>> },
  action: K,
  refusal: string,
): void {
  if (target.needsAttention) {
    throw new CommandError(
      'needs_attention',
      'An earlier change to this item still needs your decision. Settle it under "Changes need attention" first.',
    );
  }
  if (!target.permissions[action]) throw notPermitted(refusal);
}

function requireEditable(document: DocumentRecord): void {
  if (document.publish) throw publishingError();
  if (!document.hasLocalCopy) {
    throw new CommandError('not_found', 'This document is not stored on this device. Download it first.');
  }
  if (document.access === 'revoked') {
    throw new CommandError('revoked', 'You no longer have access to this document on the server, so it cannot be changed.');
  }
  if (document.role === 'viewer') {
    throw new CommandError('read_only', 'You can read this document but not add or change marks.');
  }
}

async function requireRoom(scope: DocumentScope): Promise<void> {
  if ((await scope.entityCount()) >= LIMITS.maxEntitiesPerDocument) {
    const limit = LIMITS.maxEntitiesPerDocument.toLocaleString('en-US');
    throw new CommandError('limit_reached', `This document already has ${limit} marks and replies, the most it can hold.`);
  }
}

/** Text extracted from a PDF can contain NUL or half a surrogate pair, neither of which JSON storage accepts. */
function storableText(text: string): string {
  return text.replaceAll('\0', '').toWellFormed();
}

function validBody(body: string): string {
  const text = storableText(body);
  if (text.length > LIMITS.maxBodyLength) {
    const limit = LIMITS.maxBodyLength.toLocaleString('en-US');
    throw new CommandError('invalid', `Shorten the comment to ${limit} characters or fewer.`);
  }
  return text;
}

function validReplyBody(body: string): string {
  const text = validBody(body);
  if (text.trim() === '') throw new CommandError('invalid', 'Write something before you add the reply.');
  return text;
}

function validColor(color: AnnotationColor): AnnotationColor {
  if (!ANNOTATION_COLORS.includes(color)) throw new CommandError('invalid', 'Choose one of the available colors.');
  return color;
}

/**
 * Checks everything the server checks except the page bounds, which only the open PDF knows.
 * The payload is rebuilt field by field because a stray property would change its digest.
 */
function validMark(input: NewMark): NewMark {
  const details = {
    pageIndex: input.pageIndex,
    color: validColor(input.color),
    body: validBody(input.body),
    quote: input.quote === null ? null : storableText(input.quote.slice(0, LIMITS.maxQuoteLength)),
  };
  if (!Number.isInteger(input.pageIndex) || input.pageIndex < 0) throw invalidGeometry();
  switch (input.kind) {
    case 'highlight': {
      const { quads } = input.geometry;
      if (quads.length === 0) throw invalidGeometry();
      if (quads.length > LIMITS.maxQuadsPerHighlight) {
        throw new CommandError('invalid', 'This selection has too many lines for one highlight. Mark a smaller part.');
      }
      quads.forEach(requireQuad);
      return { kind: input.kind, geometry: { quads }, ...details };
    }
    case 'area':
      requireQuad(input.geometry.quad);
      return { kind: input.kind, geometry: { quad: input.geometry.quad }, ...details };
    case 'note':
      if (!input.geometry.point.every(Number.isFinite)) throw invalidGeometry();
      return { kind: input.kind, geometry: { point: input.geometry.point }, ...details };
  }
}

function requireQuad(quad: Quad): void {
  const [x1, y1, x2, y2, x3, y3] = quad;
  const width = Math.hypot(x2 - x1, y2 - y1);
  const height = Math.hypot(x3 - x2, y3 - y2);
  const valid = quad.every(Number.isFinite) && width >= LIMITS.minQuadSide && height >= LIMITS.minQuadSide;
  if (!valid) throw invalidGeometry();
}

function invalidGeometry(): CommandError {
  return new CommandError('invalid', 'This selection is too small or too complex to mark. Try again with a different one.');
}
