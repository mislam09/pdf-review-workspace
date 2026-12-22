import { useEffect, useState } from 'react';
import { requestPersistentStorage, storageEstimate } from '../storage/db';

export interface StorageFacts {
  /** Everything this origin stores, including the application's own files; null where the browser does not say. */
  readonly usedBytes: number | null;
  /** Whether the browser promised not to delete the data by itself. */
  readonly isPersistent: boolean;
}

async function readStorageFacts(): Promise<StorageFacts> {
  const [estimate, isPersistent] = await Promise.all([
    storageEstimate(),
    globalThis.navigator?.storage?.persisted?.() ?? false,
  ]);
  return { usedBytes: estimate?.usedBytes ?? null, isPersistent };
}

/** Reads the facts again whenever `version` changes. Null until the browser has answered. */
export function useStorageFacts(version: unknown): StorageFacts | null {
  const [facts, setFacts] = useState<StorageFacts | null>(null);
  useEffect(() => {
    let isCurrent = true;
    readStorageFacts().then(
      (next) => isCurrent && setFacts(next),
      (error: unknown) => console.error('The browser did not report its storage use', error),
    );
    return () => {
      isCurrent = false;
    };
  }, [version]);
  return facts;
}

/**
 * Asks the browser to keep the data. Called once there is a document worth keeping, because
 * some browsers show a question and others decide by how much the site is used. A browser that
 * refused is asked again after the next import, when its answer may have changed.
 */
export function askToKeepStorage(): void {
  requestPersistentStorage().catch((error: unknown) => console.error('Persistent storage could not be requested', error));
}
