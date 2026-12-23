import { describe, expect, it } from 'vitest';
import type { EngineState, SyncFailureKind } from '../../src/sync/engine';
import { deriveStatus, type StatusInput } from '../../src/sync/status';

const idle: EngineState = { phase: 'idle', connected: true, failure: null, nextRetryAt: null };
const waiting = (kind: SyncFailureKind): EngineState => ({ phase: 'waiting', connected: false, failure: { kind, message: 'Reason.' }, nextRetryAt: 5000 });

const base: StatusInput = {
  document: { mode: 'shared', access: 'active', role: 'reviewer', cursor: 4, serverSequence: 4, publish: null },
  counts: { unsent: 0, acknowledged: 0, refused: 0 },
  engine: idle,
  session: 'signed-in',
  online: true,
};
const status = (change: Partial<StatusInput>) => deriveStatus({ ...base, ...change });

describe('status', () => {
  it.each<[string, Partial<StatusInput>, string, string]>([
    ['a local document', { document: { ...base.document, mode: 'local' }, engine: null, session: 'anonymous', online: false }, 'local', 'Saved on this device'],
    ['everything exchanged', {}, 'current', 'Up to date'],
    ['a run in progress', { engine: { ...idle, phase: 'running' } }, 'syncing', 'Synchronizing'],
    ['no connection', { online: false }, 'offline', 'Offline'],
    ['an unreachable server', { engine: waiting('network') }, 'offline', 'Offline'],
    ['a failing server', { engine: waiting('server') }, 'offline', 'Offline'],
    ['a server that asks for a pause', { engine: waiting('busy') }, 'syncing', 'Synchronizing'],
    ['an answer that is not understood', { engine: waiting('contract') }, 'attention', 'Changes need attention'],
    ['a full disk', { engine: waiting('storage') }, 'attention', 'Changes need attention'],
    ['refused changes', { counts: { unsent: 0, acknowledged: 0, refused: 2 } }, 'attention', 'Changes need attention'],
    ['refused changes while offline', { counts: { unsent: 0, acknowledged: 0, refused: 1 }, online: false }, 'attention', 'Changes need attention'],
    ['revoked access', { document: { ...base.document, access: 'revoked' }, engine: null }, 'attention', 'Changes need attention'],
    ['a viewer with edits from before', { document: { ...base.document, role: 'viewer' }, counts: { unsent: 1, acknowledged: 0, refused: 0 } }, 'attention', 'Changes need attention'],
    ['an expired session', { session: 'expired', engine: null }, 'signin', 'Sign in to synchronize'],
    ['a session that ended just now', { engine: { ...idle, phase: 'halted', failure: { kind: 'signin', message: '' } } }, 'signin', 'Sign in to synchronize'],
    ['an account opened offline', { session: 'offline', engine: null }, 'offline', 'Offline'],
  ])('for %s', (_name, change, state, label) => {
    expect(status(change)).toMatchObject({ state, label });
    expect(status(change).detail).not.toBe('');
  });

  it.each<[string, Partial<StatusInput>]>([
    ['with unsent changes', { counts: { unsent: 1, acknowledged: 0, refused: 0 } }],
    ['with a change that was accepted but not pulled', { counts: { unsent: 0, acknowledged: 1, refused: 0 } }],
    ['before a pull has succeeded since the connection was lost', { engine: { ...idle, connected: false } }],
    ['while the server has newer changes', { document: { ...base.document, serverSequence: 5 } }],
    ['while no engine is running', { engine: null }],
    ['while the session is unknown', { session: 'unknown', engine: null }],
  ])('is never "Up to date" %s', (_name, change) => {
    expect(status(change).state).not.toBe('current');
  });

  it('tells how many changes are waiting and when the next attempt is', () => {
    expect(status({ engine: waiting('network'), counts: { unsent: 2, acknowledged: 1, refused: 0 } })).toMatchObject({
      pendingCount: 2, nextRetryAt: 5000, detail: 'Reason. 2 changes saved on this device will be sent later.',
    });
  });

  it('tells about waiting changes and a lost connection also while another change needs a decision', () => {
    const decide = 'The server did not accept 1 change. Decide what should happen with your version.';
    const detail = (change: Partial<StatusInput>) => status({ counts: { unsent: 2, acknowledged: 0, refused: 1 }, ...change }).detail;
    expect(detail({})).toBe(`${decide} 2 changes saved on this device will be sent later.`);
    for (const offline of [{ online: false }, { session: 'offline', engine: null }, { engine: waiting('network') }] as const) {
      expect(detail(offline)).toBe(`${decide} There is no connection to the server. 2 changes saved on this device will be sent later.`);
    }
    // A viewer cannot send anything, so nothing of the kind may be promised.
    expect(detail({ document: { ...base.document, role: 'viewer' } })).toBe(decide);
  });
});
