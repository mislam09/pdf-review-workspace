/**
 * Ends a transfer that makes no progress for too long. The total time is not limited: a large
 * snapshot on a slow connection is fine as long as something keeps arriving.
 */
export class StallGuard {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** For the request; also aborts when the caller cancels. */
  readonly signal: AbortSignal;

  constructor(
    private readonly limitMs: number,
    caller?: AbortSignal,
  ) {
    this.signal = caller ? AbortSignal.any([caller, this.controller.signal]) : this.controller.signal;
    this.progress();
  }

  /** Whether the transfer was ended here. Meaningful until `stop` is called. */
  get expired(): boolean {
    return this.controller.signal.aborted;
  }

  /** Starts the wait again. */
  progress(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.controller.abort(), this.limitMs);
  }

  /** Has to be called when the transfer is over. Ends it if it was given up halfway. */
  stop(): void {
    clearTimeout(this.timer);
    this.controller.abort();
  }
}

/** Hands over a response body part by part, as it arrives. */
export async function readParts(response: Response, onPart: (part: Uint8Array) => void): Promise<void> {
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) onPart(part.value);
}
