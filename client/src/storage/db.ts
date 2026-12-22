import Dexie, { type Table } from 'dexie';
import { StorageError, toStorageError } from './errors';
import type {
  AnnotationRecord,
  DocumentRecord,
  FileRecord,
  MetaRecord,
  NewOutboxRecord,
  OutboxRecord,
  ProfileId,
  ReplyRecord,
} from './records';

export const DATABASE_NAME = 'pdf-review-workspace';

export type ConnectionProblem = 'blocked' | 'newer_version';

/**
 * Compound keys start with the profile, so two accounts on one device can hold the same
 * shared document without seeing each other's copy.
 */
export class ReviewDb extends Dexie {
  declare readonly documents: Table<DocumentRecord, [ProfileId, string]>;
  declare readonly files: Table<FileRecord, [ProfileId, string]>;
  declare readonly annotations: Table<AnnotationRecord, [ProfileId, string, string]>;
  declare readonly replies: Table<ReplyRecord, [ProfileId, string, string]>;
  declare readonly outbox: Table<OutboxRecord, number, NewOutboxRecord>;
  declare readonly meta: Table<MetaRecord, string>;

  private readonly problemListeners = new Set<(problem: ConnectionProblem) => void>();

  constructor(name: string = DATABASE_NAME) {
    // "Saved on this device" is shown once a transaction commits, so a commit has to mean
    // that the data was flushed, not merely handed to the operating system.
    super(name, { chromeTransactionDurability: 'strict' });

    // Released versions are never edited. A schema change adds a block below this one:
    //   this.version(2).stores({ <only the changed tables> }).upgrade((tx) => <convert rows>);
    // Dexie then runs every upgrade between the installed version and the current one.
    this.version(1).stores({
      documents: '[profileId+id], profileId',
      files: '[profileId+documentId], profileId',
      annotations: '[profileId+documentId+id], [profileId+documentId], profileId',
      replies:
        '[profileId+documentId+id], [profileId+documentId], [profileId+documentId+annotationId], profileId',
      outbox:
        '++seq, &opId, [profileId+documentId], [profileId+documentId+entityId], [profileId+documentId+parentId], profileId',
      meta: 'key',
    });

    this.on('versionchange', () => {
      // Another tab needs this connection gone to upgrade or delete the database. Staying
      // closed keeps old code from writing rows in a shape the new version does not expect.
      this.close({ disableAutoOpen: true });
      this.report('newer_version');
      return false;
    });
    this.on('blocked', () => {
      this.report('blocked');
      return false;
    });
  }

  /** Tells the UI that this tab cannot use storage until other tabs close or it reloads. */
  onConnectionProblem(listener: (problem: ConnectionProblem) => void): () => void {
    this.problemListeners.add(listener);
    return () => this.problemListeners.delete(listener);
  }

  private report(problem: ConnectionProblem): void {
    for (const listener of this.problemListeners) listener(problem);
  }
}

/** Opens the database now, so that a browser without usable storage fails at start-up. */
export async function openReviewDb(name?: string): Promise<ReviewDb> {
  if (typeof indexedDB === 'undefined') throw new StorageError('unavailable');
  const db = new ReviewDb(name);
  try {
    await db.open();
    return db;
  } catch (error) {
    throw toStorageError(error);
  }
}

export type PersistenceResult = 'persisted' | 'not_granted' | 'unsupported';

/** Asks the browser not to evict this origin's data under storage pressure. */
export async function requestPersistentStorage(): Promise<PersistenceResult> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.persist) return 'unsupported';
  if (await storage.persisted()) return 'persisted';
  return (await storage.persist()) ? 'persisted' : 'not_granted';
}

export interface StorageUsage {
  readonly usedBytes: number;
  readonly quotaBytes: number;
}

/** The browser's own estimate, or null where it does not offer one. */
export async function storageEstimate(): Promise<StorageUsage | null> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.estimate) return null;
  const { usage, quota } = await storage.estimate();
  return usage === undefined || quota === undefined ? null : { usedBytes: usage, quotaBytes: quota };
}
