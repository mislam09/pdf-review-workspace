/** Error classes of this application whose messages are written for the person using it. */
const WRITTEN_FOR_USERS = new Set(['CommandError', 'StorageError', 'ApiError', 'PublishError', 'EncryptedOriginalError']);

/**
 * Text to show for a failure. Compared by name, because importing ApiError here would pull
 * the server contract into the local edition.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && WRITTEN_FOR_USERS.has(error.name)) return error.message;
  return 'Something unexpected went wrong. Try again, and reload the page if it keeps happening.';
}
