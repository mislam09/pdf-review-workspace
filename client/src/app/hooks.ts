import { useCallback, useSyncExternalStore } from 'react';
import type { SessionState } from '../auth/sessionState';
import type { AccountContext } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import type { OutboxCounts } from '../sync/outbox';
import type { PublishProgress } from '../sync/publish';
import { deriveStatus, type SyncStatus } from '../sync/status';
import { useServices } from './services';

interface Observable {
  subscribe(listener: () => void): () => void;
}

/** Reads a value from an object that announces its changes. `read` must return a stable value. */
export function useObservable<Value>(source: Observable | undefined, read: () => Value): Value {
  const subscribe = useCallback(
    (listener: () => void) => source?.subscribe(listener) ?? (() => undefined),
    [source],
  );
  return useSyncExternalStore(subscribe, read);
}

function subscribeToConnection(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** What the browser says about the connection. True does not prove that the server is reachable. */
export function useIsOnline(): boolean {
  return useSyncExternalStore(subscribeToConnection, () => navigator.onLine);
}

/** The account in use, or null in the local edition. */
export function useSession(): SessionState | null {
  const session = useServices().online?.session;
  return useObservable(session, () => session?.state ?? null);
}

/** False while requests are bound to fail: the browser is offline, or the server did not answer the last time. */
export function useIsServerReachable(): boolean {
  const session = useSession();
  return useIsOnline() && session?.status !== 'offline';
}

/**
 * The account whose shared documents are shown, with the store that holds them. It stays in
 * use while its session is expired or the server is out of reach; null when there is none.
 */
export function useAccount(): AccountContext | null {
  const session = useServices().online?.session;
  return useObservable(session, () => session?.account ?? null);
}

/** Status of one document as shown in the toolbar and the library. */
export function useSyncStatus(document: DocumentRecord, counts: OutboxCounts): SyncStatus {
  const sync = useServices().online?.sync;
  const session = useSession();
  const online = useIsOnline();
  const engine = useObservable(sync, () => sync?.getState(document.id) ?? null);
  return deriveStatus({ document, counts, engine, session: session?.status ?? 'anonymous', online });
}

/** Progress of publishing a local document from this tab, or null when it is not running here. */
export function usePublishProgress(documentId: string): PublishProgress | null {
  const publisher = useServices().online?.publisher;
  return useObservable(publisher, () => publisher?.getProgress(documentId) ?? null);
}
