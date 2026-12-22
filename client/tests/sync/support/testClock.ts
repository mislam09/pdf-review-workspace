import type { Clock } from '../../../src/sync/timing';

interface Timer {
  readonly dueAt: number;
  readonly callback: () => void;
}

/** A clock that only moves when a test says so. */
export class TestClock implements Clock {
  private time = Date.parse('2026-01-05T09:00:00.000Z');
  private readonly timers = new Set<Timer>();
  /** Returned by random(); 0 makes every backoff as short as possible, 1 as long. */
  chance = 0;

  now(): number {
    return this.time;
  }

  random(): number {
    return this.chance;
  }

  schedule(callback: () => void, delayMs: number): () => void {
    const timer = { dueAt: this.time + delayMs, callback };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  }

  /** Delays of all scheduled callbacks, shortest first. */
  get pendingDelays(): number[] {
    return [...this.timers].map((timer) => timer.dueAt - this.time).sort((a, b) => a - b);
  }

  /** Moves time forward and runs what became due, in order. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const next = [...this.timers].filter((timer) => timer.dueAt <= end).sort((a, b) => a.dueAt - b.dueAt)[0];
      if (!next) break;
      this.timers.delete(next);
      this.time = Math.max(this.time, next.dueAt);
      next.callback();
    }
    this.time = end;
  }
}
