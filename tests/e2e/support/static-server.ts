import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { LOCAL_EDITION_BASE, repositoryRoot } from './environment';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.pdf': 'application/pdf', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

/** Serves the static edition the way GitHub Pages does: under a repository path, with no fallback to index.html. */
export async function serveLocalEdition(): Promise<{ server: Server; requests: string[] }> {
  const root = join(repositoryRoot, 'client/dist-local');
  if (!existsSync(join(root, 'index.html'))) throw new Error('Run "npm run build:local" before the end-to-end tests.');
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    requests.push(`${request.method} ${path}`);
    const relative = path.startsWith(LOCAL_EDITION_BASE) ? path.slice(LOCAL_EDITION_BASE.length) || 'index.html' : null;
    const file = relative === null ? null : normalize(join(root, relative));
    if (request.method !== 'GET' || !file?.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, requests };
}
