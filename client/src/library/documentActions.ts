import type { SessionStatus } from '../auth/sessionState';
import type { DocumentRecord } from '../storage/records';

export type DocumentAction = 'rename' | 'download' | 'export' | 'share' | 'remove' | 'delete';

export interface OfferedAction {
  readonly action: DocumentAction;
  /** Why the action cannot be used right now, or null if it can. */
  readonly unavailable: string | null;
}

/** What the server would say to a request; null in the local edition, which has none. */
export type ServerAccess = { readonly session: SessionStatus; readonly online: boolean } | null;

function serverProblem(server: ServerAccess): string | null {
  if (!server?.online || server.session === 'offline') return 'Needs a connection to the server';
  return server.session === 'signed-in' ? null : 'Sign in first';
}

/** The actions that make sense for a document, in menu order. */
export function offeredActions(document: DocumentRecord, server: ServerAccess): readonly OfferedAction[] {
  const { mode, access, role, hasLocalCopy, publish, publishedAt } = document;
  const isShared = mode === 'shared';
  const isActive = access === 'active';
  const isOwner = role === 'owner';
  // Changes that go through the server depend on it; everything else works offline.
  const viaServer = isShared ? serverProblem(server) : null;
  const offered: OfferedAction[] = [];
  const offer = (action: DocumentAction, isOffered: boolean, unavailable: string | null = null): void => {
    if (isOffered) offered.push({ action, unavailable });
  };
  offer('rename', isOwner && isActive && !publish, viaServer);
  offer('download', hasLocalCopy);
  offer('export', hasLocalCopy);
  offer('share', server !== null && isActive && !publish && (!isShared || publishedAt !== null), viaServer);
  offer('remove', hasLocalCopy && !publish);
  offer('delete', isShared && isOwner && isActive, viaServer);
  return offered;
}
