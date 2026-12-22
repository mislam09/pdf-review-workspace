import type { FakeRequest, FakeServer, ServerUser } from './fakeServer';

type Forward = () => Response;

/**
 * One browser profile talking to a FakeServer: it holds the session cookie, which all tabs
 * share, and the network between the two, which a test can break in various ways.
 */
export class FakeBrowser {
  /** The account in the session cookie. */
  userId: string | null = null;
  offline = false;
  readonly requests: FakeRequest[] = [];
  /** Sees every request that reaches the network. Not calling `forward` loses the request. */
  intercept: ((request: FakeRequest, forward: Forward) => Response | Promise<Response>) | null = null;

  constructor(
    readonly server: FakeServer,
    user?: ServerUser,
  ) {
    this.userId = user?.id ?? null;
  }

  readonly fetch: typeof fetch = async (input, init = {}) => {
    const { signal } = init;
    signal?.throwIfAborted();
    const url = new URL(String(input), 'http://app.test');
    const request: FakeRequest = {
      method: init.method ?? 'GET',
      path: url.pathname.replace(/^.*\/api\//, ''),
      query: url.searchParams,
      headers: new Headers(init.headers),
      body: await readBody(init.body),
    };
    signal?.throwIfAborted();
    if (this.offline) throw new TypeError('Failed to fetch');
    this.requests.push(request);
    const forward = (): Response => {
      const { response, userId } = this.server.handle(request, this.userId);
      this.userId = userId;
      return response;
    };
    const response = this.intercept ? this.intercept(request, forward) : forward();
    if (!signal) return response;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      Promise.resolve(response).then(resolve, reject);
    });
  };

  /** The next matching request takes effect on the server, but its response never arrives. */
  dropNextResponse(matches: (request: FakeRequest) => boolean): void {
    this.interceptOnce(matches, (forward) => {
      forward();
      throw new TypeError('Failed to fetch');
    });
  }

  /** The next matching request is answered with an error without reaching the application. */
  failNext(matches: (request: FakeRequest) => boolean, status: number, headers: Record<string, string> = {}): void {
    this.interceptOnce(matches, () => new Response('', { status, headers }));
  }

  /** Holds the next matching request back. Resolves once it is waiting; `release` lets it continue. */
  holdNext(matches: (request: FakeRequest) => boolean, when: 'before' | 'after' = 'before'): { waiting: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    let arrived = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const waiting = new Promise<void>((resolve) => (arrived = resolve));
    this.interceptOnce(matches, async (forward) => {
      const early = when === 'after' ? forward() : null;
      arrived();
      await gate;
      return early ?? forward();
    });
    return { waiting, release };
  }

  count(matches: (request: FakeRequest) => boolean): number {
    return this.requests.filter(matches).length;
  }

  private interceptOnce(
    matches: (request: FakeRequest) => boolean,
    action: (forward: Forward) => Response | Promise<Response>,
  ): void {
    const previous = this.intercept;
    this.intercept = (request, forward) => {
      if (!matches(request)) return previous ? previous(request, forward) : forward();
      this.intercept = previous;
      return action(forward);
    };
  }
}

export const isPush = (request: FakeRequest): boolean => request.method === 'POST' && request.path.endsWith('/operations');
export const isPull = (request: FakeRequest): boolean => request.path.endsWith('/changes');
export const isSnapshot = (request: FakeRequest): boolean => request.path.endsWith('/snapshot');
export const isUpload = (request: FakeRequest): boolean => request.method === 'POST' && request.path === 'documents';
export const isComplete = (request: FakeRequest): boolean => request.path.endsWith('/publish/complete');
export const isDelete = (request: FakeRequest): boolean => request.method === 'DELETE';

async function readBody(body: unknown): Promise<unknown> {
  if (typeof body === 'string') return JSON.parse(body);
  if (!(body instanceof FormData)) return undefined;
  // The server handles requests synchronously, so file contents are read here.
  const form = new FormData();
  for (const [name, value] of body.entries()) {
    form.append(name, typeof value === 'string' ? value : JSON.stringify([...new Uint8Array(await value.arrayBuffer())]));
  }
  return form;
}
