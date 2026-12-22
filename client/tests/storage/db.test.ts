import { describe, expect, it, vi } from 'vitest';
import { openReviewDb, requestPersistentStorage, ReviewDb, storageEstimate } from '../../src/storage/db';
import { StorageError, toStorageError } from '../../src/storage/errors';
import { openTestDb } from '../sync/support/fixtures';

function domError(name: string): DOMException {
  return new DOMException('details from the browser', name);
}

describe('storage errors', () => {
  it.each([
    ['QuotaExceededError', 'quota'],
    ['VersionError', 'newer_version'],
    ['InvalidStateError', 'closed'],
    ['SecurityError', 'unavailable'],
    ['UnknownError', 'unknown'],
  ])('explains a %s', (name, code) => {
    const error = toStorageError(domError(name));
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ code });
    expect((error as StorageError).message).not.toContain('details from the browser');
  });

  it('finds the reason inside an aborted transaction', () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError', inner: domError('QuotaExceededError') });
    expect(toStorageError(aborted)).toMatchObject({ code: 'quota' });
  });

  it('leaves other errors alone', () => {
    const error = new TypeError('a bug');
    expect(toStorageError(error)).toBe(error);
  });
});

describe('database connection', () => {
  it('reports a database that cannot be opened', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw domError('SecurityError');
    });
    await expect(openReviewDb('blocked-by-browser')).rejects.toMatchObject({ name: 'StorageError', code: 'unavailable' });
  });

  it('steps aside for a newer version in another tab and says so', async () => {
    const db = await openTestDb('upgrade');
    const problems: string[] = [];
    db.onConnectionProblem((problem) => problems.push(problem));

    const newer = indexedDB.open('upgrade', 20);
    await new Promise((resolve, reject) => {
      newer.onsuccess = resolve;
      newer.onerror = reject;
    });
    expect(problems).toEqual(['newer_version']);
    expect(db.isOpen()).toBe(false);
    // It must not reopen by itself: this tab still runs the old code.
    await expect(db.documents.count()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
    newer.result.close();
  });

  it('keeps existing data when it is opened again', async () => {
    const first = new ReviewDb('persistent');
    await first.meta.put({ key: 'k', value: 1 });
    first.close();
    const second = await openTestDb('persistent');
    expect(await second.meta.get('k')).toEqual({ key: 'k', value: 1 });
  });
});

describe('persistent storage', () => {
  it.each([
    [undefined, 'unsupported'],
    [{ persisted: async () => true, persist: async () => false }, 'persisted'],
    [{ persisted: async () => false, persist: async () => true }, 'persisted'],
    [{ persisted: async () => false, persist: async () => false }, 'not_granted'],
  ])('reports what the browser decided', async (storage, expected) => {
    vi.stubGlobal('navigator', { storage });
    expect(await requestPersistentStorage()).toBe(expected);
    vi.unstubAllGlobals();
  });

  it('passes on the browser\'s estimate, if there is one', async () => {
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 10, quota: 100 }) } });
    expect(await storageEstimate()).toEqual({ usedBytes: 10, quotaBytes: 100 });
    vi.stubGlobal('navigator', {});
    expect(await storageEstimate()).toBeNull();
    vi.unstubAllGlobals();
  });
});
