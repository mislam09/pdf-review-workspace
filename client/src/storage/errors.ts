export type StorageErrorCode =
  | 'quota'
  | 'blocked'
  | 'closed'
  | 'newer_version'
  | 'unavailable'
  | 'not_found'
  | 'wrong_profile'
  | 'unknown';

const MESSAGES: Record<StorageErrorCode, string> = {
  quota:
    'This browser has no storage space left for the application. Nothing was changed. Remove a local copy you no longer need, or free disk space, then try again.',
  blocked:
    'Another tab is still using an older version of the application. Close the other tabs, then reload this page.',
  closed: 'The connection to this browser\'s storage was closed. Reload the page to continue.',
  newer_version:
    'The application was updated in another tab. Reload this page to use the new version.',
  unavailable:
    'This browser does not allow the application to store data. Private windows and some privacy settings block it.',
  not_found: 'This document is not stored on this device.',
  wrong_profile: 'This document belongs to another account on this device.',
  unknown: 'The browser could not complete a storage operation. Nothing was changed. Try again.',
};

/** A failed storage operation, with a message that can be shown as it is. */
export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, cause?: unknown) {
    super(MESSAGES[code], { cause });
    this.name = 'StorageError';
    this.code = code;
  }
}

const CODE_BY_ERROR_NAME: Record<string, StorageErrorCode> = {
  QuotaExceededError: 'quota',
  DatabaseClosedError: 'closed',
  InvalidStateError: 'closed',
  VersionError: 'newer_version',
  VersionChangeError: 'newer_version',
  MissingAPIError: 'unavailable',
  SecurityError: 'unavailable',
  OpenFailedError: 'unavailable',
  AbortError: 'unknown',
  UnknownError: 'unknown',
  TimeoutError: 'unknown',
  TransactionInactiveError: 'unknown',
};

function namedCause(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'inner' in error ? error.inner : undefined;
}

/**
 * Dexie wraps browser errors, sometimes more than once: an aborted transaction hides the
 * quota error that aborted it. The innermost error with a specific meaning wins.
 */
function storageCode(error: unknown): StorageErrorCode | null {
  const inner = namedCause(error);
  const innerCode = inner === undefined || inner === error ? null : storageCode(inner);
  if (innerCode !== null && innerCode !== 'unknown') return innerCode;
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  return CODE_BY_ERROR_NAME[name] ?? innerCode;
}

/** Translates IndexedDB failures and passes every other error (including our own) through. */
export function toStorageError(error: unknown): unknown {
  if (error instanceof StorageError) return error;
  const code = storageCode(error);
  return code === null ? error : new StorageError(code, error);
}
