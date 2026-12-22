import { removeStack, startStack } from './support/stack';
import { serveLocalEdition } from './support/static-server';

/** Starts the production containers and the static edition; returns the matching teardown. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const { server } = await serveLocalEdition();
  await startStack();
  return async () => {
    server.close();
    if (process.env.E2E_KEEP_STACK !== '1') await removeStack();
  };
}
