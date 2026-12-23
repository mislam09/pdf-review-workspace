import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalRChannel, type LiveHub } from '../../src/sync/live';
import { TestClock } from './support/testClock';

type Handler = (...args: unknown[]) => void;

/** Behaves like a HubConnection whose connection the test controls. */
class FakeHub {
  state = 'Disconnected';
  reachable = true;
  members = new Set(['a', 'b']);
  readonly calls: string[] = [];
  private readonly handlers = new Map<string, Handler>();
  attemptFailed: () => void = () => undefined;
  private reconnected: Handler = () => undefined;
  private closed: Handler = () => undefined;

  on(name: string, handler: Handler): void {
    this.handlers.set(name, handler);
  }

  onreconnected(handler: Handler): void {
    this.reconnected = handler;
  }

  onclose(handler: Handler): void {
    this.closed = handler;
  }

  async start(): Promise<void> {
    if (!this.reachable) throw new Error('No transport works');
    this.state = 'Connected';
  }

  async stop(): Promise<void> {
    this.state = 'Disconnected';
    this.closed();
  }

  async invoke(method: string, documentId: string): Promise<boolean> {
    if (this.state !== 'Connected') throw new Error('Not connected');
    this.calls.push(`${method} ${documentId}`);
    return this.members.has(documentId);
  }

  push(name: string, message: unknown): void {
    this.handlers.get(name)?.(message);
  }

  /** What withAutomaticReconnect does after an interruption: a new connection without subscriptions. */
  reconnect(): void {
    this.state = 'Connected';
    this.reconnected();
  }

  close(): void {
    this.state = 'Disconnected';
    this.closed();
  }
}

let clock: TestClock;
let hubs: FakeHub[];
let reachable: boolean;
let channel: SignalRChannel;
const listener = { onChange: vi.fn(), onAccessChange: vi.fn(), onConnected: vi.fn(), onAttemptFailed: vi.fn() };

beforeEach(() => {
  clock = new TestClock();
  hubs = [];
  reachable = true;
  vi.clearAllMocks();
  channel = new SignalRChannel({
    clock,
    createHub: (attemptFailed) => {
      const hub = new FakeHub();
      hub.attemptFailed = attemptFailed;
      hub.reachable = reachable;
      hubs.push(hub);
      return hub as unknown as LiveHub;
    },
  });
});

const connected = (times: number): Promise<void> => vi.waitFor(() => expect(listener.onConnected).toHaveBeenCalledTimes(times));

describe('live notifications', () => {
  it('are passed on for watched documents', async () => {
    channel.watch('a');
    channel.start(listener);
    await connected(1);
    channel.watch('b');
    channel.watch('b');
    expect(hubs[0]!.calls).toEqual(['Subscribe a', 'Subscribe b']);
    hubs[0]!.push('DocumentChanged', { documentId: 'a', sequence: 7 });
    hubs[0]!.push('AccessChanged', { documentId: 'b' });
    expect(listener.onChange).toHaveBeenCalledWith('a', 7);
    expect(listener.onAccessChange).toHaveBeenCalledWith('b');
    channel.unwatch('a');
    expect(hubs[0]!.calls.at(-1)).toBe('Unsubscribe a');
  });

  it('that are malformed are ignored', async () => {
    channel.start(listener);
    await connected(1);
    for (const message of [null, 'a', { documentId: 'a' }, { documentId: 1, sequence: 1 }]) hubs[0]!.push('DocumentChanged', message);
    expect(listener.onChange).not.toHaveBeenCalled();
  });

  it('are subscribed to again after a reconnect, which also counts as news', async () => {
    channel.watch('a');
    channel.start(listener);
    await connected(1);
    hubs[0]!.reconnect();
    expect(listener.onConnected).toHaveBeenCalledTimes(2);
    expect(hubs[0]!.calls).toEqual(['Subscribe a', 'Subscribe a']);
  });

  it('report lost access when the server refuses a subscription', async () => {
    channel.watch('not-a-member');
    channel.start(listener);
    await vi.waitFor(() => expect(listener.onAccessChange).toHaveBeenCalledWith('not-a-member'));
  });
});

it('every attempt that fails is reported, but not a connection that was closed on purpose', async () => {
  channel.start(listener);
  await connected(1);
  hubs[0]!.attemptFailed();
  expect(listener.onAttemptFailed).toHaveBeenCalledTimes(1);
  reachable = false;
  hubs[0]!.close();
  expect(listener.onAttemptFailed).toHaveBeenCalledTimes(1);
  clock.advance(1000);
  await vi.waitFor(() => expect(listener.onAttemptFailed).toHaveBeenCalledTimes(2));
  await channel.stop();
  hubs[1]!.attemptFailed();
  expect(listener.onAttemptFailed).toHaveBeenCalledTimes(2);
});

describe('a missing connection', () => {
  it('is retried quietly, with growing delays, until it works', async () => {
    reachable = false;
    clock.chance = 1;
    channel.watch('a');
    channel.start(listener);
    for (const delay of [2000, 4000, 8000]) {
      await vi.waitFor(() => expect(clock.pendingDelays).toEqual([delay]));
      if (delay === 8000) reachable = true;
      clock.advance(delay);
    }
    await connected(1);
    expect(hubs).toHaveLength(4);
    expect(hubs[3]!.calls).toEqual(['Subscribe a']);
  });

  it('is retried after the server closed the connection for good', async () => {
    channel.start(listener);
    await connected(1);
    hubs[0]!.close();
    expect(clock.pendingDelays).toEqual([1000]);
    clock.advance(1000);
    await connected(2);
  });

  it('is retried at once on request, replacing the attempt that is waiting', async () => {
    reachable = false;
    channel.start(listener);
    await vi.waitFor(() => expect(clock.pendingDelays).toHaveLength(1));
    reachable = true;
    channel.reconnect();
    await connected(1);
    expect(clock.pendingDelays).toEqual([]);
    channel.reconnect();
    expect(hubs).toHaveLength(2);
  });
});

it('nothing happens after stopping, and it can be started again', async () => {
  channel.start(listener);
  await connected(1);
  await channel.stop();
  expect(clock.pendingDelays).toEqual([]);
  hubs[0]!.push('DocumentChanged', { documentId: 'a', sequence: 1 });
  expect(listener.onChange).not.toHaveBeenCalled();
  channel.start(listener);
  await connected(2);
  expect(hubs).toHaveLength(2);
});

it('stopping while connecting closes the connection that was being made', async () => {
  channel.start(listener);
  await channel.stop();
  await vi.waitFor(() => expect(hubs[0]!.state).toBe('Disconnected'));
  expect(listener.onConnected).not.toHaveBeenCalled();
  expect(clock.pendingDelays).toEqual([]);
});

it('the real SignalR client can be built and survives a server that is not there', async () => {
  const real = new SignalRChannel({ baseUrl: 'http://127.0.0.1:1/', clock });
  real.start(listener);
  await vi.waitFor(() => expect(clock.pendingDelays).toHaveLength(1), 5000);
  await real.stop();
  expect(clock.pendingDelays).toEqual([]);
});
