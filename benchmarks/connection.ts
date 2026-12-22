export interface Exchange {
  readonly method: string;
  /** Path without the query. */
  readonly path: string;
  readonly requestBytes: number;
  readonly responseBytes: number;
  /** First lines and headers of the request and its answer, written the way HTTP/1.1 does. */
  readonly headerBytes: number;
  /** From sending the request until the last byte of the answer has arrived. */
  readonly elapsedMs: number;
}

/** What an unreliable network does to one exchange. */
export type Fault = 'request lost' | 'response lost';

/**
 * Counts the headers that the application itself causes. Those that a browser adds on its own
 * account, such as User-Agent, are not included.
 */
function headerBytes(firstLine: string, headers: Headers): number {
  const lines = [firstLine, ...Array.from(headers, ([name, value]) => `${name}: ${value}`), ''];
  return Buffer.byteLength(lines.map((line) => `${line}\r\n`).join(''));
}

/**
 * Stands in for a browser's network layer: it keeps cookies, measures the bodies that the
 * application's own API client sends and receives, and can lose messages on request.
 */
export class Connection {
  private readonly cookies = new Map<string, string>();
  private recorded: Exchange[] = [];
  /** Asked before every exchange. */
  nextFault: () => Fault | null = () => null;

  constructor(private readonly origin: string) {}

  /** Returns the exchanges since the last call. */
  takeExchanges(): Exchange[] {
    const exchanges = this.recorded;
    this.recorded = [];
    return exchanges;
  }

  readonly fetch: typeof fetch = async (input, init = {}) => {
    if (typeof input !== 'string') throw new TypeError('The API client is expected to pass addresses as text.');
    const url = new URL(input, this.origin);
    const fault = this.nextFault();
    if (fault === 'request lost') throw new TypeError(fault);

    const headers = new Headers(init.headers);
    headers.set('Cookie', Array.from(this.cookies, ([name, value]) => `${name}=${value}`).join('; '));
    const start = performance.now();
    const response = await fetch(url, { ...init, headers });
    const body = await response.arrayBuffer();
    const elapsedMs = performance.now() - start;

    // A compressed body would arrive here already unpacked, and its length would be wrong.
    if (response.headers.has('Content-Encoding')) throw new Error(`${url.pathname} answered with a compressed body.`);
    this.storeCookies(response);
    // Uploads are sent as forms and are not part of what is measured.
    if (init.body === undefined || init.body === null || typeof init.body === 'string') {
      this.recorded.push({
        method: init.method ?? 'GET',
        path: url.pathname,
        requestBytes: Buffer.byteLength(init.body ?? ''),
        responseBytes: body.byteLength,
        headerBytes:
          headerBytes(`${init.method ?? 'GET'} ${url.pathname}${url.search} HTTP/1.1`, headers) +
          headerBytes(`HTTP/1.1 ${response.status} ${response.statusText}`, response.headers),
        elapsedMs,
      });
    }
    if (fault === 'response lost') throw new TypeError(fault);
    const hasBody = response.status !== 204 && response.status !== 304;
    return new Response(hasBody ? body : null, { status: response.status, headers: response.headers });
  };

  private storeCookies(response: Response): void {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0] ?? '';
      const separator = pair.indexOf('=');
      this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
}
