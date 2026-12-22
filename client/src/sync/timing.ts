/** Time and chance as the synchronization code sees them, so that tests can control both. */
export interface Clock {
  now(): number;
  /** Returns a function that cancels the callback. */
  schedule(callback: () => void, delayMs: number): () => void;
  /** Uniform in [0, 1). */
  random(): number;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
  random: () => Math.random(),
};

export const isoNow = (clock: Clock): string => new Date(clock.now()).toISOString();

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;

/**
 * Wait before the next attempt after `failures` consecutive failures (at least 1).
 *
 * The upper bound doubles each time and the actual delay is drawn from the whole range, so
 * that clients which lost the same server do not all come back at the same moment. A
 * Retry-After from the server is a lower bound.
 */
export function backoffDelay(failures: number, random: number, retryAfterMs: number | null = null): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** failures);
  const delay = BACKOFF_MIN_MS + random * (ceiling - BACKOFF_MIN_MS);
  return Math.round(Math.max(delay, retryAfterMs ?? 0));
}
