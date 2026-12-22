import { describe, expect, it } from 'vitest';
import { inMemoryLocks, webLocks } from '../../src/sync/singleFlight';
import { backoffDelay } from '../../src/sync/timing';

const never = (): AbortSignal => new AbortController().signal;

describe('in-memory locks', () => {
  it('run tasks of the same name in order and others in parallel', async () => {
    const locks = inMemoryLocks();
    const events: string[] = [];
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = locks.run('a', never(), async () => {
      events.push('first starts');
      await gate;
      events.push('first ends');
    });
    const second = locks.run('a', never(), async () => void events.push('second'));
    await locks.run('b', never(), async () => void events.push('other name'));
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(['first starts', 'other name', 'first ends', 'second']);
  });

  it('pass on after a failure', async () => {
    const locks = inMemoryLocks();
    const failing = locks.run('a', never(), () => Promise.reject(new Error('failed')));
    const next = locks.run('a', never(), async () => 'next');
    await expect(failing).rejects.toThrow('failed');
    expect(await next).toBe('next');
  });

  it('let a waiting task give up without disturbing the order', async () => {
    const locks = inMemoryLocks();
    let release = (): void => undefined;
    const first = locks.run('a', never(), () => new Promise<void>((resolve) => (release = resolve)));
    await Promise.resolve();
    const controller = new AbortController();
    const cancelled = locks.run('a', controller.signal, async () => 'never');
    let thirdRan = false;
    const third = locks.run('a', never(), async () => {
      thirdRan = true;
    });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(thirdRan).toBe(false);
    release();
    await Promise.all([first, third]);
    expect(thirdRan).toBe(true);
  });
});

it('browser locks are requested exclusively and can be aborted while waiting', async () => {
  const requests: unknown[] = [];
  const manager = {
    request: async (name: string, options: LockOptions, task: () => Promise<unknown>) => {
      requests.push([name, options.mode, options.signal instanceof AbortSignal]);
      return task();
    },
  } as unknown as LockManager;
  expect(await webLocks(manager).run('a', never(), async () => 42)).toBe(42);
  expect(requests).toEqual([['a', 'exclusive', true]]);
});

describe('backoff', () => {
  it('draws from a range that doubles up to a minute', () => {
    expect([1, 2, 3, 6, 40].map((failures) => backoffDelay(failures, 0))).toEqual([1000, 1000, 1000, 1000, 1000]);
    expect([1, 2, 3, 6, 40].map((failures) => backoffDelay(failures, 1))).toEqual([2000, 4000, 8000, 60_000, 60_000]);
    expect(backoffDelay(3, 0.5)).toBe(4500);
  });

  it('never comes back earlier than the server asked for', () => {
    expect(backoffDelay(1, 0, 90_000)).toBe(90_000);
    expect(backoffDelay(6, 1, 5_000)).toBe(60_000);
  });
});
