import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { connect } from 'node:net';
import { APP_PORT } from './environment';

export interface ProxiedExchange {
  method: string;
  path: string;
  requestBytes: number;
  status: number | null;
  /** True when the server answered but the client never received that answer. */
  dropped: boolean;
}

type Matcher = (request: IncomingMessage) => boolean;

/**
 * Sits between one browser context and the real server. It never answers on the server's
 * behalf; its only powers are to lose a response after the server has finished producing
 * it, to refuse live-update connections, and to record how many bytes were sent.
 */
export class FaultProxy {
  readonly exchanges: ProxiedExchange[] = [];
  private drops: { matches: Matcher; thenRefuse: boolean }[] = [];
  private refuseMatchers: Matcher[] = [];
  private readonly sockets = new Set<Socket>();

  private constructor(private readonly server: Server) {}

  static async start(): Promise<FaultProxy> {
    const server = createServer();
    const proxy = new FaultProxy(server);
    server.on('connection', (socket) => {
      proxy.sockets.add(socket);
      socket.on('close', () => proxy.sockets.delete(socket));
    });
    server.on('request', (request, response) => {
      if (proxy.refuseMatchers.some((matches) => matches(request))) {
        request.socket.destroy();
        return;
      }
      const exchange: ProxiedExchange = {
        method: request.method ?? 'GET',
        path: request.url ?? '/',
        requestBytes: 0,
        status: null,
        dropped: false,
      };
      proxy.exchanges.push(exchange);
      // The Host header passes through unchanged, so the server sees the origin the browser sees.
      const upstream = httpRequest({
        host: '127.0.0.1', port: APP_PORT, method: request.method, path: request.url, headers: request.headers,
      });
      request.on('data', (chunk: Buffer) => { exchange.requestBytes += chunk.length; });
      request.pipe(upstream);
      upstream.on('error', () => request.socket.destroy());
      upstream.on('response', (answer) => {
        exchange.status = answer.statusCode ?? null;
        const dropIndex = proxy.drops.findIndex(({ matches }) => matches(request));
        if (dropIndex >= 0) {
          const [drop] = proxy.drops.splice(dropIndex, 1);
          answer.resume();
          // Waiting for the end proves that the server completed the request, including its commit.
          answer.on('end', () => {
            exchange.dropped = true;
            if (drop?.thenRefuse) proxy.refuseMatchers.push(drop.matches);
            request.socket.destroy();
          });
          return;
        }
        response.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        answer.pipe(response);
      });
      response.on('close', () => upstream.destroy());
    });
    server.on('upgrade', (request, socket, head) => {
      if (proxy.refuseMatchers.some((matches) => matches(request))) {
        socket.destroy();
        return;
      }
      const upstream = connect(APP_PORT, '127.0.0.1', () => {
        const headers: string[] = [];
        for (let i = 0; i < request.rawHeaders.length; i += 2) headers.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
        upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
        upstream.write(head);
        upstream.pipe(socket).pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return proxy;
  }

  get url(): string {
    return `http://localhost:${(this.server.address() as AddressInfo).port}/`;
  }

  /**
   * Loses the response to the next matching request, after the server has completed it. With
   * `thenRefuse`, matching requests are refused from then on, so that repeating it has to wait.
   */
  dropNextResponse(matches: Matcher, { thenRefuse = false } = {}): void {
    this.drops.push({ matches, thenRefuse });
  }

  /** Closes matching connections without contacting the server, until `allowAll` is called. */
  refuse(matches: Matcher): void {
    this.refuseMatchers.push(matches);
  }

  allowAll(): void {
    this.drops = [];
    this.refuseMatchers = [];
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => this.server.close((error) => (error ? reject(error) : resolve())));
  }
}
