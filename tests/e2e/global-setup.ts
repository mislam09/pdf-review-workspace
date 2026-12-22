import { removeStack, startStack } from './support/stack';

/** Starts the production containers and returns the matching teardown. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  await startStack();
  return async () => {
    if (process.env.E2E_KEEP_STACK !== '1') await removeStack();
  };
}
