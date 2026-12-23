import { HubConnectionBuilder, LogLevel, type HubConnection } from '@microsoft/signalr';
import { z } from '../api/zod';
import { backoffDelay, systemClock, type Clock } from './timing';

export interface LiveListener {
  /** The document has changes up to `sequence`, or was renamed if that is not news. */
  onChange(documentId: string, sequence: number): void;
  /** The user's membership or role changed. */
  onAccessChange(documentId: string): void;
  /** (Re)connected: anything may have happened in between. */
  onConnected(): void;
  /** An attempt to connect failed: the server may be gone, or the session may have ended. */
  onAttemptFailed(): void;
}

/**
 * Low-latency hints that a document changed. Messages carry no review data and may be lost,
 * so they only ever cause an ordinary pull; everything still works without this channel.
 */
export interface LiveChannel {
  start(listener: LiveListener): void;
  stop(): Promise<void>;
  watch(documentId: string): void;
  unwatch(documentId: string): void;
  /** Tries again right away if there is no connection, instead of waiting for the next attempt. */
  reconnect(): void;
}

export type LiveHub = Pick<
  HubConnection,
  'on' | 'onreconnected' | 'onclose' | 'start' | 'stop' | 'invoke' | 'state'
>;

export interface SignalRChannelOptions {
  readonly baseUrl?: string;
  readonly clock?: Clock;
  /** The hub calls `attemptFailed` whenever it has tried to restore its connection in vain. */
  readonly createHub?: (attemptFailed: () => void) => LiveHub;
}

const changeMessage = z.object({ documentId: z.string(), sequence: z.number().int() });
const accessMessage = z.object({ documentId: z.string() });

export class SignalRChannel implements LiveChannel {
  private readonly clock: Clock;
  private readonly createHub: (attemptFailed: () => void) => LiveHub;
  private readonly documents = new Set<string>();
  private listener: LiveListener | null = null;
  private hub: LiveHub | null = null;
  private failures = 0;
  private cancelRetry: (() => void) | null = null;

  constructor(options: SignalRChannelOptions = {}) {
    const { baseUrl = import.meta.env.BASE_URL, clock = systemClock } = options;
    this.clock = clock;
    this.createHub = options.createHub ?? ((attemptFailed) => buildHub(`${baseUrl}hubs/review`, clock, attemptFailed));
  }

  start(listener: LiveListener): void {
    this.listener = listener;
    if (!this.hub && !this.cancelRetry) void this.connect();
  }

  async stop(): Promise<void> {
    this.listener = null;
    this.documents.clear();
    this.cancelRetry?.();
    this.cancelRetry = null;
    const { hub } = this;
    this.hub = null;
    await hub?.stop();
  }

  watch(documentId: string): void {
    if (this.documents.has(documentId)) return;
    this.documents.add(documentId);
    if (this.hub?.state === 'Connected') void this.subscribe(this.hub, documentId);
  }

  unwatch(documentId: string): void {
    if (!this.documents.delete(documentId) || this.hub?.state !== 'Connected') return;
    // A subscription left behind only causes hints that nobody listens to.
    this.hub.invoke('Unsubscribe', documentId).catch(ignoreLostConnection);
  }

  reconnect(): void {
    if (!this.listener || this.hub?.state === 'Connected') return;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.failures = 0;
    const waiting = this.hub;
    this.hub = null;
    void waiting?.stop();
    void this.connect();
  }

  private async connect(): Promise<void> {
    const hub = this.createHub(() => this.listener?.onAttemptFailed());
    this.hub = hub;
    hub.on('DocumentChanged', (message: unknown) => {
      const parsed = changeMessage.safeParse(message);
      if (parsed.success) this.listener?.onChange(parsed.data.documentId, parsed.data.sequence);
    });
    hub.on('AccessChanged', (message: unknown) => {
      const parsed = accessMessage.safeParse(message);
      if (parsed.success) this.listener?.onAccessChange(parsed.data.documentId);
    });
    hub.onreconnected(() => this.connected(hub));
    hub.onclose(() => this.retryLater(hub));
    try {
      await hub.start();
    } catch {
      // The server may not be reachable, or a proxy may not allow any of the transports.
      if (this.hub === hub) this.listener?.onAttemptFailed();
      this.retryLater(hub);
      return;
    }
    if (this.hub === hub) this.connected(hub);
    else await hub.stop();
  }

  private connected(hub: LiveHub): void {
    if (this.hub !== hub) return;
    this.failures = 0;
    for (const documentId of this.documents) void this.subscribe(hub, documentId);
    this.listener?.onConnected();
  }

  private async subscribe(hub: LiveHub, documentId: string): Promise<void> {
    const member: unknown = await hub.invoke('Subscribe', documentId).catch(ignoreLostConnection);
    if (member === false && this.hub === hub) this.listener?.onAccessChange(documentId);
  }

  private retryLater(hub: LiveHub): void {
    if (this.hub !== hub) return;
    this.hub = null;
    this.failures += 1;
    this.cancelRetry = this.clock.schedule(() => {
      this.cancelRetry = null;
      void this.connect();
    }, backoffDelay(this.failures, this.clock.random()));
  }
}

/** The connection went away during a call. Reconnecting subscribes to everything again. */
function ignoreLostConnection(): undefined {
  return undefined;
}

function buildHub(url: string, clock: Clock, attemptFailed: () => void): HubConnection {
  return new HubConnectionBuilder()
    .withUrl(url)
    .withAutomaticReconnect({
      // Never null: a laptop that slept for a day should reconnect like any other.
      nextRetryDelayInMilliseconds: ({ previousRetryCount }) => {
        if (previousRetryCount > 0) attemptFailed();
        return backoffDelay(previousRetryCount + 1, clock.random());
      },
    })
    // Failed attempts are expected while offline and would fill the console.
    .configureLogging(LogLevel.None)
    .build();
}
