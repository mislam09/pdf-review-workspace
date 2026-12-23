import type { SessionStatus } from '../auth/sessionState';
import type { DocumentRecord } from '../storage/records';
import type { EngineState } from './engine';
import type { OutboxCounts } from './outbox';

export type SyncStateName = 'local' | 'offline' | 'syncing' | 'current' | 'attention' | 'signin';

const LABELS = {
  local: 'Saved on this device',
  offline: 'Offline',
  syncing: 'Synchronizing',
  current: 'Up to date',
  attention: 'Changes need attention',
  signin: 'Sign in to synchronize',
} as const satisfies Record<SyncStateName, string>;

export type SyncLabel = (typeof LABELS)[SyncStateName];

export interface SyncStatus {
  readonly state: SyncStateName;
  readonly label: SyncLabel;
  /** One or two sentences for a tooltip or details panel. */
  readonly detail: string;
  /** Changes on this device that the server has not confirmed, including refused ones. */
  readonly pendingCount: number;
  /** Milliseconds since the epoch of the next automatic attempt, if one is scheduled. */
  readonly nextRetryAt: number | null;
}

export interface StatusInput {
  readonly document: Pick<DocumentRecord, 'mode' | 'access' | 'role' | 'cursor' | 'serverSequence' | 'publish'>;
  readonly counts: OutboxCounts;
  /** Null when no engine runs for the document, for example while signed out. */
  readonly engine: EngineState | null;
  readonly session: SessionStatus;
  /** What the browser believes; it can be wrong when it says true. */
  readonly online: boolean;
}

function changes(count: number): string {
  return count === 1 ? '1 change' : `${count} changes`;
}

/**
 * Derives the status shown in the toolbar from actual state only. "Up to date" requires
 * proof: an empty outbox and a pull that succeeded since the connection was last lost.
 */
export function deriveStatus(input: StatusInput): SyncStatus {
  const { document, counts, engine, session, online } = input;
  const { unsent, acknowledged, refused } = counts;
  const failure = engine?.failure ?? null;
  const status = (state: SyncStateName, detail: string): SyncStatus => ({
    state,
    label: LABELS[state],
    detail,
    pendingCount: document.mode === 'local' ? 0 : unsent + refused,
    nextRetryAt: state === 'local' ? null : (engine?.nextRetryAt ?? null),
  });

  if (document.mode === 'local') {
    return status(
      'local',
      document.publish
        ? 'This document is being published. Editing is paused until that has finished.'
        : 'This document exists only in this browser. It has not been uploaded.',
    );
  }

  if (document.access === 'revoked') {
    const kept = unsent + refused > 0 ? ` with ${changes(unsent + refused)} that cannot be sent` : '';
    return status('attention', `You no longer have access to this document on the server. The copy on this device was kept${kept}.`);
  }
  if (session === 'expired' || session === 'anonymous' || failure?.kind === 'signin') {
    const saved = unsent > 0 ? ` ${changes(unsent)} saved on this device will be sent after you sign in.` : '';
    return status('signin', `You are not signed in to the server.${saved}`);
  }
  const isCutOff = !online || session === 'offline';
  if (refused > 0) {
    // The decision comes first, but it must not hide that other changes are waiting as well: for
    // the connection, or for the decision if they belong to the same mark.
    const connection = isCutOff || failure?.kind === 'network' ? ' There is no connection to the server.' : '';
    const waiting = unsent > 0 && document.role !== 'viewer' ? ` Not sent yet: ${changes(unsent)} saved on this device.` : '';
    return status(
      'attention',
      `The server did not accept ${changes(refused)}. Decide what should happen with your version.${connection}${waiting}`,
    );
  }
  if (document.role === 'viewer' && unsent > 0) {
    return status('attention', `You can now only read this document, so ${changes(unsent)} made on this device cannot be sent.`);
  }
  if (failure && (failure.kind === 'contract' || failure.kind === 'storage' || failure.kind === 'unexpected')) {
    return status('attention', failure.message);
  }
  const saved = unsent > 0 ? ` ${changes(unsent)} saved on this device will be sent later.` : '';
  if (isCutOff) return status('offline', `There is no connection to the server.${saved}`);
  if (failure?.kind === 'network' || failure?.kind === 'server') return status('offline', `${failure.message}${saved}`);

  const proven = engine?.phase === 'idle' && engine.connected && document.cursor >= document.serverSequence;
  if (proven && unsent === 0 && acknowledged === 0) {
    return status('current', 'All changes on this device and on the server have been exchanged.');
  }
  if (failure) return status('syncing', failure.message);
  return status('syncing', unsent > 0 ? `Sending ${changes(unsent)}.` : 'Checking for changes on the server.');
}
