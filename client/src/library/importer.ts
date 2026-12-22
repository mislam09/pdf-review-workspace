import { LIMITS } from '../domain/model';
import { inspectPdf } from '../pdf/engine';
import { StorageError } from '../storage/errors';
import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { errorMessage } from '../ui/errorMessage';
import { formatBytes } from '../ui/format';

export interface ImportFailure {
  readonly id: number;
  readonly fileName: string;
  readonly message: string;
}

export interface ImportState {
  /** The file being checked now, and its place in everything chosen since the importer was idle. */
  readonly checking: { readonly fileName: string; readonly position: number; readonly total: number } | null;
  readonly failures: readonly ImportFailure[];
}

const IDLE: ImportState = { checking: null, failures: [] };

/**
 * Adds PDF files to the local library, one after another. A file is read, parsed and drawn
 * once before anything is stored, so a file that fails leaves nothing behind.
 */
export class Importer {
  private current = IDLE;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private started = 0;
  private total = 0;
  private lastFailureId = 0;
  private cancellation = new AbortController();

  constructor(private readonly store: ProfileStore) {}

  get state(): ImportState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves with the documents that were added. Files that were not are listed in `state.failures`. */
  open(files: readonly File[]): Promise<DocumentRecord[]> {
    if (this.started === this.total) {
      this.started = 0;
      this.total = 0;
      this.update({ failures: [] });
    }
    this.total += files.length;
    const { signal } = this.cancellation;
    const added = this.queue.then(() => this.importAll(files, signal));
    this.queue = added;
    return added;
  }

  /** Stops after the current step. Documents that were added before stay in the library. */
  cancel(): void {
    this.cancellation.abort();
    this.cancellation = new AbortController();
  }

  dismissFailures(): void {
    this.update({ failures: [] });
  }

  private async importAll(files: readonly File[], signal: AbortSignal): Promise<DocumentRecord[]> {
    const added: DocumentRecord[] = [];
    for (const file of files) {
      this.started += 1;
      if (signal.aborted) continue;
      this.update({ checking: { fileName: file.name, position: this.started, total: this.total } });
      try {
        added.push(await this.importFile(file, signal));
      } catch (error) {
        if (!signal.aborted) this.reportFailure(file.name, error);
      }
    }
    this.update({ checking: null });
    return added;
  }

  private async importFile(file: File, signal: AbortSignal): Promise<DocumentRecord> {
    // Checked before reading: somebody may drop a video of several gigabytes.
    if (file.size > LIMITS.maxFileBytes) {
      const limit = formatBytes(LIMITS.maxFileBytes);
      throw new RefusedFileError(`It is ${formatBytes(file.size)} large. The largest file this application can open is ${limit}.`);
    }
    if (file.size === 0) throw new RefusedFileError('The file is empty.');
    const bytes = await readBytes(file);
    const inspection = await inspectPdf(bytes, { signal });
    if (!inspection.ok) throw new RefusedFileError(inspection.message);
    signal.throwIfAborted();
    return this.store.importDocument({
      // The bytes that were checked, not the file on disk, which may have changed since.
      file: new Blob([bytes], { type: 'application/pdf' }),
      originalName: file.name,
      pageCount: inspection.pageCount,
    });
  }

  private reportFailure(fileName: string, error: unknown): void {
    const isRefused = error instanceof RefusedFileError;
    const isStorageFull = error instanceof StorageError && error.code === 'quota';
    if (!isRefused && !isStorageFull) console.error(`Importing ${fileName} failed`, error);
    this.lastFailureId += 1;
    const message = isRefused ? error.message : errorMessage(error);
    this.update({ failures: [...this.current.failures, { id: this.lastFailureId, fileName, message }] });
  }

  private update(change: Partial<ImportState>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** A problem with the file itself. The message is written for the user. */
class RefusedFileError extends Error {}

async function readBytes(file: File): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch (cause) {
    throw new RefusedFileError('It could not be read. It may be a folder, or it was moved or deleted.', { cause });
  }
}
