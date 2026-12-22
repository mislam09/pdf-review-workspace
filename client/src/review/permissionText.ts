import type { DocumentRecord } from '../storage/records';

/** Why nobody can add or change marks at the moment, or null when they can. */
export function editingUnavailable(document: Pick<DocumentRecord, 'publish' | 'access' | 'role'>): string | null {
  if (document.publish) return 'Marks cannot be changed while the document is being uploaded.';
  if (document.access === 'revoked') return 'You no longer have access on the server. You can still read and export this copy.';
  if (document.role === 'viewer') return 'You can read this document but not add or change marks.';
  return null;
}
