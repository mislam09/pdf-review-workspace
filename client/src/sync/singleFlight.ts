/** Runs tasks with the same name one after another. */
export interface SingleFlight {
  run<T>(name: string, signal: AbortSignal, task: () => Promise<T>): Promise<T>;
}

/** Uses the browser's lock manager, which also covers other tabs and releases locks of closed ones. */
export function webLocks(locks: LockManager): SingleFlight {
  return {
    async run<T>(name: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
      return await locks.request(name, { mode: 'exclusive', signal }, task);
    },
  };
}

/** For environments without `navigator.locks`; it only covers the page it runs in. */
export function inMemoryLocks(): SingleFlight {
  const tails = new Map<string, Promise<void>>();
  return {
    async run<T>(name: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
      signal.throwIfAborted();
      const previous = tails.get(name) ?? Promise.resolve();
      let release = (): void => undefined;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = previous.then(() => current);
      tails.set(name, tail);
      try {
        await waitFor(previous, signal);
        return await task();
      } finally {
        release();
        if (tails.get(name) === tail) tails.delete(name);
      }
    },
  };
}

function waitFor(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
  });
}

export function defaultSingleFlight(): SingleFlight {
  const locks = globalThis.navigator?.locks as LockManager | undefined;
  return locks ? webLocks(locks) : inMemoryLocks();
}
