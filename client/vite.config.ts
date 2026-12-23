import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

const pdfjsRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

/** Decoder and font data that PDF.js loads by URL at runtime. */
const PDFJS_DIRECTORIES = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const PDFJS_BASE = 'pdfjs';

/** Serves PDF.js data files in development and emits them into the build, so nothing comes from a CDN. */
function pdfjsAssets(): Plugin {
  const files = PDFJS_DIRECTORIES.flatMap((directory) =>
    readdirSync(join(pdfjsRoot, directory)).map((name) => `${directory}/${name}`),
  ).filter((file) => statSync(join(pdfjsRoot, file)).isFile());
  const known = new Set(files);
  const contentTypes: Record<string, string> = { '.wasm': 'application/wasm', '.js': 'text/javascript' };
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '').split('?')[0] ?? '';
        const marker = `/${PDFJS_BASE}/`;
        const file = path.includes(marker) ? path.slice(path.indexOf(marker) + marker.length) : '';
        if (!known.has(file)) return next();
        response.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream');
        createReadStream(join(pdfjsRoot, file)).pipe(response);
      });
    },
    generateBundle() {
      for (const file of files) {
        this.emitFile({ type: 'asset', fileName: `${PDFJS_BASE}/${file}`, source: readFileSync(join(pdfjsRoot, file)) });
      }
    },
  };
}

/** Ships the license texts next to the bundle they apply to. */
function licenseNotices(): Plugin {
  const notices = new URL('../THIRD_PARTY_NOTICES.md', import.meta.url);
  return {
    name: 'license-notices',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'third-party-notices.txt', source: readFileSync(notices) });
    },
  };
}

/** Search engines and link previews show this text, so it promises only what the edition can do. */
function pageDescription(content: string): Plugin {
  return {
    name: 'page-description',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'description', content }, injectTo: 'head' }],
  };
}

export default defineConfig(({ mode }) => {
  const localEdition = mode === 'local-edition';
  const description = localEdition
    ? 'Read, annotate and review PDF documents on this device.'
    : 'Read, annotate and review PDF documents on this device or with invited reviewers.';
  const base = process.env.BASE_PATH ?? (localEdition ? '/pdf-review-workspace/' : '/');
  const api = process.env.API_ORIGIN ?? 'http://localhost:5080';
  return {
    base,
    define: { __LOCAL_EDITION__: JSON.stringify(localEdition) },
    build: {
      outDir: localEdition ? 'dist-local' : 'dist',
      target: 'es2023',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': api,
        '/health': api,
        '/hubs': { target: api, ws: true },
      },
    },
    plugins: [
      react(),
      pdfjsAssets(),
      licenseNotices(),
      pageDescription(description),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        manifest: {
          name: 'PDF Review Workspace',
          short_name: 'PDF Review',
          description,
          id: base,
          start_url: base,
          scope: base,
          display: 'standalone',
          background_color: '#dfe3e6',
          theme_color: '#ffffff',
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // Only the build output is cached. API responses and PDFs never go into Cache Storage.
          globPatterns: ['**/*.{js,mjs,css,html,svg,png,ico,wasm,bcmap,pfb,ttf,icc,pdf,txt}'],
          // The PDF.js worker is larger than Workbox's 2 MiB default, which would silently leave it out.
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          navigateFallback: `${base}index.html`,
          navigateFallbackDenylist: [/^\/api\//, /^\/hubs\//, /^\/health\//],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
        },
      }),
    ],
    worker: { format: 'es' },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.{ts,tsx}'],
      setupFiles: ['./vitest.setup.ts'],
      restoreMocks: true,
      // Some tests repeat a scenario dozens of times, which takes a while on a busy machine.
      testTimeout: 30_000,
    },
  };
});
