import type { ServerLimits } from '../api/contract';
import type { AccountUser, ProfileId } from '../storage/records';

/**
 * 'unknown'   the server has not been asked yet;
 * 'signed-in' the server confirmed the session;
 * 'expired'   an account was used here, but its session has ended;
 * 'offline'   the server could not be reached, so nothing is known about the session;
 * 'anonymous' no account is in use.
 */
export type SessionStatus = 'unknown' | 'anonymous' | 'signed-in' | 'expired' | 'offline';

export interface SessionState {
  readonly status: SessionStatus;
  /** The account in use. Unless the status is 'signed-in', it is the one remembered from before. */
  readonly user: AccountUser | null;
  /** Limits of this server; null until it has answered once. */
  readonly limits: ServerLimits | null;
  /** Profile whose shared documents are shown. 'local' when no account is in use. */
  readonly profileId: ProfileId;
}
