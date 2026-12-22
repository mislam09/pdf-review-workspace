export type PageEvent = 'online' | 'offline' | 'visible' | 'hidden' | 'focus';

/** What the synchronization code needs to know about the browser tab it runs in. */
export interface PageEnvironment {
  isOnline(): boolean;
  isVisible(): boolean;
  subscribe(listener: (event: PageEvent) => void): () => void;
}

export function browserPage(): PageEnvironment {
  return {
    isOnline: () => navigator.onLine,
    isVisible: () => document.visibilityState === 'visible',
    subscribe(listener) {
      const lifetime = new AbortController();
      const { signal } = lifetime;
      window.addEventListener('online', () => listener('online'), { signal });
      window.addEventListener('offline', () => listener('offline'), { signal });
      window.addEventListener('focus', () => listener('focus'), { signal });
      document.addEventListener(
        'visibilitychange',
        () => listener(document.visibilityState === 'visible' ? 'visible' : 'hidden'),
        { signal },
      );
      return () => lifetime.abort();
    },
  };
}
