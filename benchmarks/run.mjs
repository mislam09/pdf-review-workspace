// Entry point of `npm run benchmark`. The benchmark uses the client's own modules, which are written
// for a bundler, so it is loaded through Vite instead of directly by Node.js.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const { module } = await runnerImport(fileURLToPath(new URL('benchmark.ts', import.meta.url)), {
  configFile: false,
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'warn',
});
await module.runBenchmark();
