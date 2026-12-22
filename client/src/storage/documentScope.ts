import type { Annotation, Reply } from '../domain/model';
import type { ReviewDb } from './db';
import { StorageError, toStorageError } from './errors';
import type {
  AnnotationRecord,
  DocumentRecord,
  NewOutboxRecord,
  OutboxRecord,
  ProfileId,
  ReplyRecord,
} from './records';

/**
 * One document of one profile. Everything that reads or writes review rows goes through
 * this class, so no query can be written that forgets the profile.
 */
export class DocumentScope {
  constructor(
    readonly db: ReviewDb,
    readonly profileId: ProfileId,
    readonly documentId: string,
  ) {}

  private get key(): [ProfileId, string] {
    return [this.profileId, this.documentId];
  }

  /** Runs `work` in one transaction: either all of its writes are kept or none. */
  async transact<T>(work: () => Promise<T>): Promise<T> {
    const { db } = this;
    try {
      return await db.transaction('rw', [db.documents, db.files, db.annotations, db.replies, db.outbox, db.meta], work);
    } catch (error) {
      throw toStorageError(error);
    }
  }

  document(): Promise<DocumentRecord | undefined> {
    return this.db.documents.get(this.key);
  }

  async requireDocument(): Promise<DocumentRecord> {
    const document = await this.document();
    if (document === undefined) throw new StorageError('not_found');
    return document;
  }

  async putDocument(document: DocumentRecord): Promise<void> {
    if (document.profileId !== this.profileId || document.id !== this.documentId) throw new StorageError('wrong_profile');
    await this.db.documents.put(document);
  }

  async patchDocument(patch: Partial<Omit<DocumentRecord, 'id' | 'profileId'>>): Promise<void> {
    await this.putDocument({ ...(await this.requireDocument()), ...patch });
  }

  annotation(id: string): Promise<AnnotationRecord | undefined> {
    return this.db.annotations.get([...this.key, id]);
  }

  annotations(): Promise<AnnotationRecord[]> {
    return this.db.annotations.where('[profileId+documentId]').equals(this.key).toArray();
  }

  async putAnnotation(annotation: Annotation, foreignRevision: number): Promise<void> {
    await this.db.annotations.put({
      ...annotation,
      profileId: this.profileId,
      documentId: this.documentId,
      foreignRevision,
    });
  }

  /** Removes a mark together with its replies, as the server does for a deleted thread. */
  async deleteAnnotation(id: string): Promise<void> {
    await this.db.annotations.delete([...this.key, id]);
    await this.db.replies.where('[profileId+documentId+annotationId]').equals([...this.key, id]).delete();
  }

  reply(id: string): Promise<ReplyRecord | undefined> {
    return this.db.replies.get([...this.key, id]);
  }

  replies(): Promise<ReplyRecord[]> {
    return this.db.replies.where('[profileId+documentId]').equals(this.key).toArray();
  }

  repliesTo(annotationId: string): Promise<ReplyRecord[]> {
    return this.db.replies
      .where('[profileId+documentId+annotationId]')
      .equals([...this.key, annotationId])
      .toArray();
  }

  async putReply(reply: Reply, foreignRevision: number): Promise<void> {
    await this.db.replies.put({
      ...reply,
      profileId: this.profileId,
      documentId: this.documentId,
      foreignRevision,
    });
  }

  async deleteReply(id: string): Promise<void> {
    await this.db.replies.delete([...this.key, id]);
  }

  /** Marks and replies the server currently has, plus creations it has not answered yet. */
  async entityCount(): Promise<number> {
    const annotations = await this.db.annotations.where('[profileId+documentId]').equals(this.key).count();
    const replies = await this.db.replies.where('[profileId+documentId]').equals(this.key).count();
    const pending = (await this.operations()).filter(
      (op) => (op.type === 'annotation.create' || op.type === 'reply.create') && op.state !== 'rejected',
    );
    return annotations + replies + pending.length;
  }

  /** Outbox in the order the edits were made. */
  operations(): Promise<OutboxRecord[]> {
    // Entries that share an index key are returned in primary key order, which is `seq`.
    return this.db.outbox.where('[profileId+documentId]').equals(this.key).toArray();
  }

  async operationById(opId: string): Promise<OutboxRecord | undefined> {
    const operation = await this.db.outbox.where('opId').equals(opId).first();
    return operation?.profileId === this.profileId && operation.documentId === this.documentId ? operation : undefined;
  }

  /** Operations on one mark or reply, and those on replies below it when it is a mark. */
  async operationsAround(entityId: string): Promise<OutboxRecord[]> {
    const own = await this.db.outbox
      .where('[profileId+documentId+entityId]')
      .equals([...this.key, entityId])
      .toArray();
    const below = await this.db.outbox
      .where('[profileId+documentId+parentId]')
      .equals([...this.key, entityId])
      .toArray();
    return [...own, ...below].sort((a, b) => a.seq - b.seq);
  }

  async addOperations(operations: readonly NewOutboxRecord[]): Promise<void> {
    operations.forEach((operation) => this.assertOwned(operation));
    await this.db.outbox.bulkAdd([...operations]);
  }

  async addOperation(operation: NewOutboxRecord): Promise<void> {
    this.assertOwned(operation);
    await this.db.outbox.add(operation);
  }

  async putOperation(operation: OutboxRecord): Promise<void> {
    this.assertOwned(operation);
    await this.db.outbox.put(operation);
  }

  async deleteOperations(seqs: readonly number[]): Promise<void> {
    await this.db.outbox.bulkDelete([...seqs]);
  }

  /** Stores many rows at once, for a snapshot of a document with thousands of marks. */
  async putCanonical(
    annotations: readonly Annotation[],
    replies: readonly Reply[],
    foreignRevision: (entity: Annotation | Reply) => number,
  ): Promise<void> {
    const { profileId, documentId } = this;
    const owned = <T extends Annotation | Reply>(entity: T) => ({
      ...entity,
      profileId,
      documentId,
      foreignRevision: foreignRevision(entity),
    });
    await this.db.annotations.bulkPut(annotations.map(owned));
    await this.db.replies.bulkPut(replies.map(owned));
  }

  /** Deletes the canonical rows only; the outbox and the document row stay. */
  async clearCanonical(): Promise<void> {
    await this.db.annotations.where('[profileId+documentId]').equals(this.key).delete();
    await this.db.replies.where('[profileId+documentId]').equals(this.key).delete();
  }

  async clearOutbox(): Promise<void> {
    await this.db.outbox.where('[profileId+documentId]').equals(this.key).delete();
  }

  async file(): Promise<Blob | undefined> {
    return (await this.db.files.get(this.key))?.blob;
  }

  async putFile(blob: Blob): Promise<void> {
    await this.db.files.put({ profileId: this.profileId, documentId: this.documentId, blob });
  }

  async deleteFile(): Promise<void> {
    await this.db.files.delete(this.key);
  }

  async deleteDocument(): Promise<void> {
    await this.db.documents.delete(this.key);
  }

  private assertOwned(operation: NewOutboxRecord): void {
    if (operation.profileId !== this.profileId || operation.documentId !== this.documentId) {
      throw new StorageError('wrong_profile');
    }
  }
}
