import { describe, expect, it } from 'vitest';
import type { Annotation, Reply } from '../../src/domain/model';
import type { OperationBody } from '../../src/domain/operations';
import type { OutboxRecord } from '../../src/storage/records';
import type { Viewer } from '../../src/sync/permissions';
import { project } from '../../src/sync/project';

const ME = 'me';
const viewer = (overrides: Partial<Viewer> = {}): Viewer => ({ userId: ME, displayName: 'Me', role: 'reviewer', editable: true, ...overrides });

function mark(id: string, overrides: Partial<Annotation> = {}): Annotation {
  return {
    id, kind: 'note', geometry: { point: [1, 2] }, pageIndex: 0, color: 'yellow', body: `text of ${id}`, quote: null,
    resolved: false, authorId: ME, authorName: 'Me', createdAt: '2026-01-05T09:00:00.000Z', updatedAt: '2026-01-05T09:00:00.000Z',
    revision: 1, deleted: false, ...overrides,
  } as Annotation;
}

function reply(id: string, annotationId: string, overrides: Partial<Reply> = {}): Reply {
  return {
    id, annotationId, body: `reply ${id}`, authorId: ME, authorName: 'Me', createdAt: '2026-01-05T09:00:00.000Z',
    updatedAt: '2026-01-05T09:00:00.000Z', revision: 1, deleted: false, ...overrides,
  };
}

let seq = 0;
function operation(body: OperationBody, entityId: string, overrides: Partial<OutboxRecord> = {}): OutboxRecord {
  seq += 1;
  return {
    seq, opId: `op-${seq}`, profileId: 'user:me', documentId: 'doc', entityId, parentId: null, baseRevision: 1, afterOpId: null,
    state: 'queued', createdAt: '2026-01-05T10:00:00.000Z', editedAt: '2026-01-05T11:00:00.000Z', sentAt: null, ackSequence: null,
    ackRevision: null, code: null, message: null, remote: null, base: null, attemptId: null, ...body, ...overrides,
  } as OutboxRecord;
}

const create = (body: string, pageIndex = 0): OperationBody => ({
  type: 'annotation.create',
  payload: { kind: 'note', geometry: { point: [5, 6] }, pageIndex, color: 'pink', body, quote: null },
});

describe('visible marks', () => {
  it('are numbered by page, age and ID, including those that were not sent yet', () => {
    const { marks } = project({
      viewer: viewer(),
      annotations: [
        mark('c', { pageIndex: 1 }),
        mark('b'),
        mark('a'),
        mark('d', { createdAt: '2026-01-05T08:00:00.000Z' }),
      ],
      replies: [],
      operations: [operation(create('new'), 'new'), operation(create('later page', 2), 'last')],
    });
    expect(marks.map(({ id, number }) => [id, number])).toEqual([['d', 1], ['a', 2], ['b', 3], ['new', 4], ['c', 5], ['last', 6]]);
  });

  it('show the author\'s edits in every state before they arrive in the change feed', () => {
    const update: OperationBody = { type: 'annotation.update', payload: { color: 'blue', body: 'edited' } };
    for (const state of ['queued', 'sent', 'acked'] as const) {
      const { marks } = project({ viewer: viewer(), annotations: [mark('a')], replies: [], operations: [operation(update, 'a', { state })] });
      expect(marks).toMatchObject([{ body: 'edited', color: 'blue', revision: 1, pending: state !== 'acked', updatedAt: '2026-01-05T11:00:00.000Z' }]);
    }
  });

  it('leave out refused changes and everything after them', () => {
    const update = (body: string): OperationBody => ({ type: 'annotation.update', payload: { color: 'blue', body } });
    const { marks, attention } = project({
      viewer: viewer(),
      annotations: [mark('a', { body: 'server text', revision: 2 })],
      replies: [],
      operations: [
        operation(update('mine'), 'a', { state: 'conflict', base: mark('a'), remote: mark('a', { body: 'server text', revision: 2 }) }),
        operation({ type: 'annotation.setResolved', payload: { resolved: true } }, 'a', { baseRevision: null }),
        operation(create('refused'), 'refused', { state: 'rejected', code: 'invalid_payload', message: 'No.' }),
      ],
    });
    expect(marks).toMatchObject([{ id: 'a', body: 'server text', resolved: false, needsAttention: true, pending: false }]);
    expect(attention).toMatchObject([
      { kind: 'conflict', mine: { body: 'mine', resolved: true }, remote: { body: 'server text' }, dependents: [{ type: 'annotation.setResolved' }] },
      { kind: 'rejected', mine: { body: 'refused' }, remote: null, options: { retry: false, discard: true } },
    ]);
  });

  it('do not reappear because of an edit to something that was deleted', () => {
    const operations = [
      operation({ type: 'annotation.update', payload: { color: 'blue', body: 'x' } }, 'gone'),
      operation({ type: 'reply.create', payload: { annotationId: 'gone', body: 'x' } }, 'r', { parentId: 'gone' }),
    ];
    expect(project({ viewer: viewer(), annotations: [], replies: [], operations })).toEqual({ marks: [], attention: [] });
  });

  it('are not duplicated when a snapshot contains a mark whose receipt is missing', () => {
    const { marks } = project({
      viewer: viewer(), annotations: [mark('a', { body: 'edited elsewhere', revision: 2 })], replies: [],
      operations: [operation(create('first text'), 'a', { state: 'sent' })],
    });
    expect(marks).toMatchObject([{ id: 'a', body: 'edited elsewhere' }]);
  });

  it('carry their replies in order of age', () => {
    const { marks } = project({
      viewer: viewer(), annotations: [mark('a')],
      replies: [reply('late', 'a', { createdAt: '2026-01-05T12:00:00.000Z' }), reply('early', 'a'), reply('orphan', 'other')],
      operations: [operation({ type: 'reply.create', payload: { annotationId: 'a', body: 'mine' } }, 'middle', { parentId: 'a' })],
    });
    expect(marks[0]?.replies.map(({ id, pending }) => [id, pending])).toEqual([['early', false], ['middle', true], ['late', false]]);
  });
});

describe('permissions', () => {
  const theirs = { authorId: 'other', authorName: 'Other' };
  const all = { edit: true, delete: true, resolve: true, reply: true };
  const none = { edit: false, delete: false, resolve: false, reply: false };

  it.each<[string, Partial<Viewer>, object, object]>([
    ['reviewer', { role: 'reviewer' }, all, { ...none, reply: true }],
    ['owner', { role: 'owner' }, all, { ...all, edit: false }],
    ['viewer', { role: 'viewer' }, none, none],
    ['owner of a document that cannot be edited now', { role: 'owner', editable: false }, none, none],
  ])('of a %s', (_name, overrides, own, others) => {
    const { marks } = project({ viewer: viewer(overrides), annotations: [mark('mine'), mark('theirs', theirs)], replies: [], operations: [] });
    expect(marks.map(({ id, isMine, permissions }) => [id, isMine, permissions])).toEqual([
      ['mine', true, own],
      ['theirs', false, others],
    ]);
  });

  it('decide whether a conflict can be settled with the own version', () => {
    const resolved = operation({ type: 'annotation.setResolved', payload: { resolved: true } }, 'a', {
      state: 'conflict', base: mark('a', theirs), remote: mark('a', { ...theirs, revision: 2 }),
    });
    const options = (role: Viewer['role']) =>
      project({ viewer: viewer({ role }), annotations: [mark('a', theirs)], replies: [], operations: [resolved] }).attention[0]?.options;
    expect(options('owner')).toMatchObject({ keepServer: true, reapply: true });
    expect(options('viewer')).toMatchObject({ keepServer: true, reapply: false });
  });

  it('do not allow restoring somebody else\'s text under the own name', () => {
    const remote = mark('a', { ...theirs, deleted: true, body: '' });
    const resolved = operation({ type: 'annotation.setResolved', payload: { resolved: true } }, 'a', { state: 'conflict', base: mark('a', theirs), remote });
    const [item] = project({ viewer: viewer({ role: 'owner' }), annotations: [], replies: [], operations: [resolved] }).attention;
    expect(item?.options).toMatchObject({ restoreAsNew: false, discard: true });
  });
});

it('does not take more work per operation when there are more of them', () => {
  const readsPerOperation = (marks: number): number => {
    let reads = 0;
    const counted = (target: OutboxRecord): OutboxRecord =>
      new Proxy(target, {
        get(record, field) {
          reads += 1;
          return Reflect.get(record, field) as unknown;
        },
      });
    const operations = Array.from({ length: marks }, (_, index) => [
      operation(create('refused'), `mark-${index}`, { state: 'rejected', code: 'entity_limit_reached' }),
      operation({ type: 'reply.create', payload: { annotationId: `mark-${index}`, body: 'waiting' } }, `reply-${index}`, { parentId: `mark-${index}` }),
      operation({ type: 'annotation.update', payload: { color: 'blue', body: 'edited' } }, `known-${index}`),
    ]).flat();
    const annotations = Array.from({ length: marks }, (_, index) => mark(`known-${index}`));
    const { attention, marks: visible } = project({ viewer: viewer(), annotations, replies: [], operations: operations.map(counted) });
    expect([attention.length, visible.length, attention[0]?.dependents.length]).toEqual([marks, marks, 1]);
    return reads / operations.length;
  };
  expect(readsPerOperation(2000)).toBeLessThan(2 * readsPerOperation(20));
});
