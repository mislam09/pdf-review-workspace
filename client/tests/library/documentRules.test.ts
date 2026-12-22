import { describe, expect, it } from 'vitest';
import { offeredActions, type ServerAccess } from '../../src/library/documentActions';
import { describeThreads, documentCondition, latestActivity } from '../../src/library/documentFacts';
import type { DocumentRecord } from '../../src/storage/records';
import type { SyncStateName, SyncStatus } from '../../src/sync/status';

const SIGNED_IN: ServerAccess = { session: 'signed-in', online: true };

function record(overrides: Partial<DocumentRecord>): DocumentRecord {
  const createdAt = '2026-01-05T09:00:00.000Z';
  const base = { mode: 'local', role: 'owner', access: 'active', hasLocalCopy: true, publish: null, publishedAt: null, lastOpenedAt: null };
  return { ...base, createdAt, modifiedAt: createdAt, ...overrides } as DocumentRecord;
}

const shared = (overrides: Partial<DocumentRecord> = {}) => record({ mode: 'shared', publishedAt: '2026-01-05T10:00:00.000Z', ...overrides });
const publishing = (error: { code: string; message: string } | null) => record({ publish: { error } as DocumentRecord['publish'] });
const actions = (document: DocumentRecord, server: ServerAccess = SIGNED_IN) => offeredActions(document, server).map(({ action }) => action);

describe('offeredActions', () => {
  it.each<[string, DocumentRecord, ServerAccess, string[]]>([
    ['a local document', record({}), SIGNED_IN, ['rename', 'download', 'export', 'share', 'remove']],
    ['a local document in the local edition', record({}), null, ['rename', 'download', 'export', 'remove']],
    ['a document that is being uploaded', publishing(null), SIGNED_IN, ['download', 'export']],
    ['a shared document of the owner', shared(), SIGNED_IN, ['rename', 'download', 'export', 'share', 'remove', 'delete']],
    ['a shared document of a reviewer', shared({ role: 'reviewer' }), SIGNED_IN, ['download', 'export', 'share', 'remove']],
    ['one that is not on this device', shared({ role: 'viewer', hasLocalCopy: false }), SIGNED_IN, ['share']],
    ['one without access', shared({ access: 'revoked' }), SIGNED_IN, ['download', 'export', 'remove']],
    ['an upload left unfinished elsewhere', shared({ publishedAt: null, hasLocalCopy: false }), SIGNED_IN, ['rename', 'delete']],
  ])('offers what applies to %s', (_, document, server, expected) => {
    expect(actions(document, server)).toEqual(expected);
  });

  it('says why an action that needs the server has to wait', () => {
    const reasons = (server: ServerAccess) =>
      offeredActions(shared(), server).filter(({ unavailable }) => unavailable !== null).map(({ action, unavailable }) => `${action}: ${unavailable}`);
    expect(reasons(SIGNED_IN)).toEqual([]);
    expect(reasons({ session: 'signed-in', online: false })).toEqual([
      'rename: Needs a connection to the server',
      'share: Needs a connection to the server',
      'delete: Needs a connection to the server',
    ]);
    expect(reasons({ session: 'expired', online: true })).toContain('delete: Sign in first');
  });
});

describe('what a row says', () => {
  it('counts threads', () => {
    expect([describeThreads(0, 0), describeThreads(3, 0), describeThreads(3, 1), describeThreads(0, 2)]).toEqual([
      'No marks',
      '3 open',
      '3 open, 1 resolved',
      '0 open, 2 resolved',
    ]);
  });

  it('prefers the time of the last opening', () => {
    expect(latestActivity(record({})).label).toBe('Added');
    expect(latestActivity(shared()).label).toBe('Last changed');
    expect(latestActivity(shared({ lastOpenedAt: '2026-02-01T08:00:00.000Z' }))).toEqual({ at: '2026-02-01T08:00:00.000Z', label: 'Last opened' });
  });

  const status = (state: SyncStateName, pendingCount = 0) => ({ state, pendingCount, label: 'Label of the state' }) as unknown as SyncStatus;

  it('stays silent about a document that is up to date', () => {
    expect(documentCondition(shared(), status('current'), false)).toBeNull();
    expect(documentCondition(record({}), status('local'), false)).toBeNull();
    expect(documentCondition(shared(), status('offline'), false)).toBeNull();
  });

  it('calls an upload running only where it runs', () => {
    expect(documentCondition(publishing(null), status('local'), true)?.text).toBe('Being uploaded');
    expect(documentCondition(publishing(null), status('local'), false)?.text).toBe('Upload not finished');
  });

  it.each<[string, DocumentRecord, SyncStatus, string]>([
    ['changes that wait for a connection', shared(), status('offline', 2), '2 changes not synchronized'],
    ['changes that wait for a sign-in', shared(), status('signin', 1), '1 change not synchronized'],
    ['a problem', shared(), status('attention'), 'Label of the state'],
    ['lost access', shared({ access: 'revoked' }), status('attention'), 'No longer shared with you'],
    ['an upload that failed', publishing({ code: 'network', message: '' }), status('local'), 'Upload paused. Open the document to continue.'],
    ['an upload left unfinished elsewhere', shared({ publishedAt: null }), status('current'), 'Upload not finished'],
  ])('mentions %s', (_, document, syncStatus, text) => {
    expect(documentCondition(document, syncStatus, false)?.text).toBe(text);
  });
});
