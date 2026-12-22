// @vitest-environment jsdom
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { xhrUpload, type UploadProgress, type UploadRequest } from '../../src/api/upload';

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** A real HTTP server, because progress events and aborts depend on an actual transfer. */
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  server = createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', '*, X-CSRF-TOKEN');
    response.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    if (request.method === 'OPTIONS') response.end();
    else handler(request, response);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/documents`;
}

function upload(url: string, overrides: Partial<UploadRequest> = {}) {
  const form = new FormData();
  form.append('title', 'Title');
  form.append('file', new Blob(['x'.repeat(200_000)]), 'file.pdf');
  return xhrUpload({
    url, form, headers: { 'X-CSRF-TOKEN': 'token' }, signal: new AbortController().signal, stallTimeoutMs: 5000, ...overrides,
  });
}

describe('upload with progress', () => {
  it('sends the form with its headers and reports the bytes that were sent', async () => {
    let received = '';
    let token: unknown;
    const url = await serve((request, response) => {
      token = request.headers['x-csrf-token'];
      request.on('data', (chunk: Buffer) => (received += chunk.toString('latin1')));
      request.on('end', () => {
        response.writeHead(429, { 'Retry-After': '3' });
        response.end('{"code":"rate_limited"}');
      });
    });
    const progress: UploadProgress[] = [];
    const result = await upload(url, { onProgress: (event) => progress.push(event) });
    expect(result).toEqual({ status: 429, body: '{"code":"rate_limited"}', retryAfter: '3' });
    expect(token).toBe('token');
    expect(received.indexOf('name="title"')).toBeLessThan(received.indexOf('name="file"'));
    expect(progress.at(-1)!.sentBytes).toBe(progress.at(-1)!.totalBytes);
    expect(progress.at(-1)!.totalBytes).toBeGreaterThan(200_000);
  });

  it('can be cancelled', async () => {
    const controller = new AbortController();
    const url = await serve(() => controller.abort());
    await expect(upload(url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(upload(url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports a broken connection as a network failure', async () => {
    const url = await serve((request) => request.socket.destroy());
    await expect(upload(url)).rejects.toMatchObject({ kind: 'network', code: 'unreachable' });
  });

  it('gives up when nothing moves any more', async () => {
    const url = await serve((request) => request.resume());
    await expect(upload(url, { stallTimeoutMs: 50 })).rejects.toMatchObject({ kind: 'network', code: 'timeout' });
  });
});
