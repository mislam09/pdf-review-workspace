import type { DocumentRole } from '../domain/model';
import type { DocumentRecord } from '../storage/records';
import type { SyncStatus } from '../sync/status';
import { count } from '../ui/format';

export const ROLE_LABELS: Record<DocumentRole, string> = { owner: 'Owner', reviewer: 'Reviewer', viewer: 'Viewer' };

export function describeThreads(open: number, resolved: number): string {
  if (open + resolved === 0) return 'No marks';
  return resolved === 0 ? `${open} open` : `${open} open, ${resolved} resolved`;
}

/** The time that says most about the document, and what happened then. */
export function latestActivity(document: DocumentRecord): { readonly at: string; readonly label: string } {
  if (document.lastOpenedAt !== null) return { at: document.lastOpenedAt, label: 'Last opened' };
  if (document.mode === 'shared') return { at: document.modifiedAt, label: 'Last changed' };
  return { at: document.createdAt, label: 'Added' };
}

export interface DocumentCondition {
  readonly tone: 'attention' | 'progress';
  readonly text: string;
}

/**
 * What deserves a remark in the list, or null when there is nothing out of the ordinary.
 * `isUploading` tells whether this tab is working on the upload; what other tabs do is unknown.
 */
export function documentCondition(
  document: DocumentRecord,
  status: SyncStatus,
  isUploading: boolean,
): DocumentCondition | null {
  const { mode, access, publish, publishedAt, hasLocalCopy } = document;
  if (isUploading) return { tone: 'progress', text: 'Being uploaded' };
  if (publish?.error) return { tone: 'attention', text: 'Upload paused. Open the document to continue.' };
  if (publish) return { tone: 'attention', text: 'Upload not finished' };
  if (mode === 'local') return null;
  if (access === 'revoked') return { tone: 'attention', text: 'No longer shared with you' };
  if (publishedAt === null) return { tone: 'attention', text: 'Upload not finished' };
  if (!hasLocalCopy) return null;
  const waiting = status.pendingCount > 0 ? `${count(status.pendingCount, 'change')} not synchronized` : null;
  switch (status.state) {
    case 'local':
    case 'current':
      return null;
    case 'attention':
      return { tone: 'attention', text: status.label };
    case 'syncing':
      return { tone: 'progress', text: status.label };
    // Being offline or signed out concerns the whole list, which says so once above it.
    case 'offline':
    case 'signin':
      return waiting === null ? null : { tone: 'attention', text: waiting };
  }
}
