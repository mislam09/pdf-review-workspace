import { useSyncExternalStore } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface OfflineSupport {
  /** True once every file of the application is stored, so that it opens without a connection. */
  readonly worksOffline: boolean;
  /**
   * 'ready': a newer version has been downloaded and waits for a reload. 'replaced': another
   * tab has switched to it, and the files of the version running here are no longer stored.
   */
  readonly update: 'ready' | 'replaced' | null;
}

let current: OfflineSupport = { worksOffline: false, update: null };
let activateUpdate: () => Promise<void> = async () => undefined;
const listeners = new Set<() => void>();

function change(changes: Partial<OfflineSupport>): void {
  current = { ...current, ...changes };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOfflineSupport(): OfflineSupport {
  return useSyncExternalStore(subscribe, () => current);
}

/** Registers the service worker. Call it once, when the application starts. */
export function startOfflineSupport(): void {
  if (!('serviceWorker' in navigator)) return;
  const { serviceWorker } = navigator;
  activateUpdate = registerSW({
    immediate: true,
    onNeedRefresh: () => change({ update: 'ready' }),
    // Accepting an update in one tab activates it for all of them. Without this handler the
    // others would reload by themselves, whatever somebody was typing there.
    onNeedReload: () => undefined,
    onRegisterError: (error: unknown) => console.error('The application could not be stored for offline use', error),
  });
  // The first worker takes over a page that had none. Every later one is an update.
  let hasWorker = serviceWorker.controller !== null;
  serviceWorker.addEventListener('controllerchange', () => {
    if (hasWorker) change({ update: 'replaced' });
    hasWorker = true;
  });
  // A worker only becomes active after it has stored every file it is responsible for.
  serviceWorker.ready.then(
    () => change({ worksOffline: true }),
    (error: unknown) => console.error('The service worker did not start', error),
  );
}

/** Switches to the new version. Only ever called because somebody asked for it. */
export async function reloadWithUpdate(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  // Another tab may have activated the new version already; then a plain reload is enough.
  if (!registration?.waiting) return location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  await activateUpdate();
}
