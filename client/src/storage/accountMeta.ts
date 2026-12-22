import type { ReviewDb } from './db';
import { StorageError } from './errors';
import { accountProfile, type AccountUser, type ProfileId } from './records';

const ACCOUNT_KEY = 'account';

/**
 * The account last used in this browser. It decides whose cached documents are shown while
 * the server cannot be asked; it proves nothing to the server.
 */
export async function rememberedAccount(db: ReviewDb): Promise<AccountUser | null> {
  const value = (await db.meta.get(ACCOUNT_KEY))?.value;
  return isAccountUser(value) ? value : null;
}

export async function rememberAccount(db: ReviewDb, user: AccountUser): Promise<void> {
  await db.meta.put({ key: ACCOUNT_KEY, value: user });
}

export async function forgetAccount(db: ReviewDb): Promise<void> {
  await db.meta.delete(ACCOUNT_KEY);
}

export async function isRememberedProfile(db: ReviewDb, profileId: ProfileId): Promise<boolean> {
  const user = await rememberedAccount(db);
  return user !== null && accountProfile(user.id) === profileId;
}

/**
 * Guards transactions that add rows for an account. Signing out in one tab deletes them; a
 * download that finishes later in another tab must not bring any of them back.
 */
export async function requireRememberedProfile(db: ReviewDb, profileId: ProfileId): Promise<void> {
  if (!(await isRememberedProfile(db, profileId))) throw new StorageError('wrong_profile');
}

function isAccountUser(value: unknown): value is AccountUser {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'username' in value &&
    typeof value.username === 'string' &&
    'displayName' in value &&
    typeof value.displayName === 'string'
  );
}
