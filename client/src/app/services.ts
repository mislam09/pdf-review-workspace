import { createContext, use } from 'react';
import type { OnlineServices } from '../auth/onlineServices';
import { openReviewDb, type ReviewDb } from '../storage/db';
import { ProfileStore } from '../storage/profileStore';

/** The long-lived objects behind the UI. They exist once per tab. */
export interface AppServices {
  readonly db: ReviewDb;
  /** Documents that are used without an account. */
  readonly local: ProfileStore;
  /** Accounts, sharing and synchronization; null in the local edition. */
  readonly online: OnlineServices | null;
}

export const ServicesContext = createContext<AppServices | null>(null);

export function useServices(): AppServices {
  const services = use(ServicesContext);
  if (!services) throw new Error('useServices needs a ServicesContext above it');
  return services;
}

/** Opens local storage and, in the full edition, connects to the server in the background. */
export async function startServices(): Promise<AppServices> {
  const db = await openReviewDb();
  let online: OnlineServices | null = null;
  // The build replaces this constant, so the local edition contains none of the code below it.
  if (!__LOCAL_EDITION__) {
    const { OnlineServices } = await import('../auth/onlineServices');
    online = new OnlineServices(db);
    await startOnline(online);
  }
  return { db, local: ProfileStore.local(db), online };
}

/**
 * Waits only until the account remembered on this device is known, so that its documents are
 * there from the first render. The server's answer arrives later, or never while offline.
 */
async function startOnline(online: OnlineServices): Promise<void> {
  const rememberedAccountKnown = new Promise<void>((resolve) => {
    const stopListening = online.session.subscribe(() => {
      stopListening();
      resolve();
    });
  });
  const started = online.start().catch((error: unknown) => console.error('The session could not be read', error));
  await Promise.race([rememberedAccountKnown, started]);
}
