import { describe, expect, it } from 'vitest';
import type { OperationBody } from '../../src/domain/operations';
import type { OutboxRecord } from '../../src/storage/records';
import { planEdit, planResult, selectBatch, type Edit, type EditContext, type OutboxPlan, type Stamp } from '../../src/sync/outboxPlan';

const PROFILE = 'user:me';
const DOCUMENT = 'document';
const MARK = 'mark';
const LIMITS = { maxOperations: 100, maxBytes: 1_000_000 };

const createBody = (body: string): OperationBody => ({
  type: 'annotation.create',
  payload: { kind: 'note', geometry: { point: [1, 2] }, pageIndex: 0, color: 'yellow', body, quote: null },
});
const updateBody = (body: string): OperationBody => ({ type: 'annotation.update', payload: { color: 'blue', body } });
const resolveBody = (resolved: boolean): OperationBody => ({ type: 'annotation.setResolved', payload: { resolved } });
const deleteBody: OperationBody = { type: 'annotation.delete', payload: {} };
const replyBody = (body: string): OperationBody => ({ type: 'reply.create', payload: { annotationId: MARK, body } });

const edit = (body: OperationBody, entityId = MARK, parentId: string | null = null): Edit => ({ ...body, entityId, parentId });

let nextSeq = 1;
function record(body: OperationBody, fields: Partial<OutboxRecord> = {}): OutboxRecord {
  const seq = nextSeq++;
  return {
    seq,
    opId: `op-${seq}`,
    profileId: PROFILE,
    documentId: DOCUMENT,
    entityId: MARK,
    parentId: null,
    baseRevision: body.type.endsWith('.create') ? 0 : 1,
    afterOpId: null,
    state: 'queued',
    createdAt: 't0',
    editedAt: 't0',
    sentAt: null,
    ackSequence: null,
    ackRevision: null,
    code: null,
    message: null,
    remote: null,
    base: null,
    attemptId: null,
    ...body,
    ...fields,
  } as OutboxRecord;
}

const stamp: Stamp = { profileId: PROFILE, documentId: DOCUMENT, now: 't1', newId: () => 'new-op' };

function plan(body: OperationBody, context: Partial<EditContext>): OutboxPlan {
  return planEdit(
    edit(body),
    { chain: [], below: [], canonicalRevision: 3, foreignRevision: 3, seenRevision: 3, before: null, ...context },
    stamp,
  );
}

describe('merging edits that were never sent', () => {
  it('bases the first edit on the revision that was on screen', () => {
    const { add, put, remove } = plan(updateBody('a'), {});
    expect(add).toMatchObject([{ type: 'annotation.update', baseRevision: 3, afterOpId: null, state: 'queued' }]);
    expect([put, remove]).toEqual([[], []]);
  });

  const create = record(createBody('first'));
  const update = record(updateBody('first'), { baseRevision: 3 });
  const resolve = record(resolveBody(true), { baseRevision: 3 });

  it.each<[string, OutboxRecord[], OperationBody, Partial<OutboxRecord>]>([
    ['create + update', [create], updateBody('second'), { seq: create.seq, opId: create.opId, type: 'annotation.create', payload: expect.objectContaining({ kind: 'note', color: 'blue', body: 'second' }) }],
    ['update + update', [update], updateBody('second'), { seq: update.seq, opId: update.opId, payload: { color: 'blue', body: 'second' }, baseRevision: 3 }],
    ['resolve + reopen', [resolve], resolveBody(false), { seq: resolve.seq, payload: { resolved: false }, baseRevision: 3 }],
    ['update + resolve + update', [update, record(resolveBody(true), { baseRevision: null, afterOpId: update.opId })], updateBody('third'), { seq: update.seq, payload: { color: 'blue', body: 'third' } }],
  ])('%s becomes one operation that keeps its ID', (_name, chain, body, expected) => {
    const result = plan(body, { chain });
    expect(result).toMatchObject({ add: [], remove: [] });
    expect(result.put).toHaveLength(1);
    expect(result.put[0]).toMatchObject({ ...expected, editedAt: 't1' });
  });

  it('keeps resolve separate from create and update, behind them', () => {
    expect(plan(resolveBody(true), { chain: [create] }).add).toMatchObject([{ baseRevision: null, afterOpId: create.opId }]);
    expect(plan(resolveBody(true), { chain: [update] }).add).toMatchObject([{ baseRevision: null, afterOpId: update.opId }]);
  });

  it('removes a mark that was never sent together with everything below it', () => {
    const later = record(resolveBody(true), { baseRevision: null, afterOpId: create.opId });
    const reply = record(replyBody('hello'), { entityId: 'reply', parentId: MARK });
    const result = plan(deleteBody, { chain: [create, later], below: [reply] });
    expect(result).toEqual({ add: [], put: [], remove: [create.seq, later.seq, reply.seq] });
  });

  it('replaces queued edits by a deletion with the earliest base', () => {
    const later = record(resolveBody(true), { baseRevision: null, afterOpId: update.opId });
    const result = plan(deleteBody, { chain: [update, later], canonicalRevision: 3 });
    expect(result.remove).toEqual([update.seq, later.seq]);
    expect(result.add).toMatchObject([{ type: 'annotation.delete', baseRevision: 3, afterOpId: null }]);
  });
});

describe('edits behind an operation that may have reached the server', () => {
  const sent = record(updateBody('sent'), { state: 'sent', baseRevision: 3 });

  it.each([updateBody('later'), resolveBody(true), deleteBody])('waits for its receipt: $type', (body) => {
    const result = plan(body, { chain: [sent] });
    expect(result.put).toEqual([]);
    expect(result.remove).toEqual([]);
    expect(result.add).toMatchObject([{ type: body.type, baseRevision: null, afterOpId: sent.opId }]);
  });

  it('merges into the queued edit behind it, never into the sent one', () => {
    const waiting = record(updateBody('waiting'), { baseRevision: null, afterOpId: sent.opId });
    const result = plan(updateBody('latest'), { chain: [sent, waiting] });
    expect(result.put).toMatchObject([{ seq: waiting.seq, baseRevision: null, payload: { body: 'latest' } }]);
  });

  it('puts a deletion in the place of the queued edit behind it', () => {
    const waiting = record(updateBody('waiting'), { baseRevision: null, afterOpId: sent.opId });
    const result = plan(deleteBody, { chain: [sent, waiting] });
    expect(result.remove).toEqual([waiting.seq]);
    expect(result.add).toMatchObject([{ baseRevision: null, afterOpId: sent.opId }]);
  });

  it('continues from the receipt when the operation is acknowledged but not pulled yet', () => {
    const acked = record(updateBody('acked'), { state: 'acked', ackSequence: 9, ackRevision: 4 });
    expect(plan(updateBody('later'), { chain: [acked] }).add).toMatchObject([{ baseRevision: 4 }]);
  });
});

describe('edits based on text that somebody else has replaced', () => {
  it('keeps the revision that was on screen', () => {
    const result = plan(updateBody('mine'), { canonicalRevision: 5, foreignRevision: 5, seenRevision: 3 });
    expect(result.add).toMatchObject([{ baseRevision: 3 }]);
  });

  it('is not misled by the author\'s own later operations', () => {
    const own = plan(updateBody('mine'), { canonicalRevision: 5, foreignRevision: 3, seenRevision: 3 });
    expect(own.add).toMatchObject([{ baseRevision: 5 }]);
  });

  it('lowers the base of a queued edit it is merged into', () => {
    const queued = record(updateBody('newer base'), { baseRevision: 5 });
    const result = plan(updateBody('mine'), { chain: [queued], canonicalRevision: 5, foreignRevision: 5, seenRevision: 3 });
    expect(result.put).toMatchObject([{ baseRevision: 3 }]);
  });

  it('does not inherit a revision from the receipt of the operation in front of it', () => {
    const sent = record(resolveBody(true), { state: 'sent', baseRevision: 5 });
    const { add } = plan(updateBody('mine'), { chain: [sent], canonicalRevision: 5, foreignRevision: 5, seenRevision: 3 });
    expect(add).toMatchObject([{ baseRevision: 3, afterOpId: sent.opId }]);
    const waiting = { ...add[0]!, seq: 1000 } as OutboxRecord;
    const accepted = { opId: sent.opId, status: 'accepted', sequence: 9, revision: 6, code: null, message: null, current: null } as const;
    expect(planResult([sent, waiting], accepted, 8).put.map((operation) => operation.seq)).toEqual([sent.seq]);
  });
});

describe('choosing a batch', () => {
  const ids = (operations: readonly OutboxRecord[]): string[] => selectBatch(operations, LIMITS).map((operation) => operation.opId);

  it('sends one operation per entity and leaves independent entities alone', () => {
    const first = record(updateBody('a'), { entityId: 'one' });
    const second = record(resolveBody(true), { entityId: 'one', baseRevision: null, afterOpId: first.opId });
    const other = record(updateBody('b'), { entityId: 'two' });
    expect(ids([first, second, other])).toEqual([first.opId, other.opId]);
  });

  it('holds everything behind a refused operation, but nothing else', () => {
    const refused = record(updateBody('a'), { entityId: 'one', state: 'conflict' });
    const dependent = record(updateBody('b'), { entityId: 'one', baseRevision: null });
    const other = record(updateBody('c'), { entityId: 'two' });
    expect(ids([refused, dependent, other])).toEqual([other.opId]);
  });

  it('offers operations with an unknown outcome again', () => {
    const sent = record(updateBody('a'), { state: 'sent' });
    expect(ids([sent])).toEqual([sent.opId]);
  });

  it('sends a reply only after its mark was accepted, whatever their order in the outbox', () => {
    const reply = record(replyBody('hello'), { entityId: 'reply', parentId: MARK });
    const mark = record(createBody('mark'));
    expect(ids([reply, mark])).toEqual([mark.opId]);
    expect(ids([reply, { ...mark, state: 'acked' }])).toEqual([reply.opId]);
    expect(ids([reply, { ...mark, state: 'rejected' }])).toEqual([]);
  });

  it('delays deleting a mark until the author\'s own reply edits are through', () => {
    const reply = record(replyBody('hello'), { entityId: 'reply', parentId: MARK, state: 'sent' });
    const replyEdit = record({ type: 'reply.update', payload: { body: 'b' } }, { entityId: 'reply', parentId: MARK, baseRevision: null });
    const deletion = record(deleteBody);
    expect(ids([reply, replyEdit, deletion])).toEqual([reply.opId]);
    expect(ids([{ ...replyEdit, baseRevision: 1 }, deletion])).toEqual([replyEdit.opId, deletion.opId]);
    expect(ids([{ ...reply, state: 'rejected' }, replyEdit, deletion])).toEqual([deletion.opId]);
  });

  it('respects the limits on number and size without changing the order', () => {
    const operations = Array.from({ length: 150 }, (_, index) => record(createBody('x'.repeat(100)), { entityId: `mark-${index}` }));
    expect(selectBatch(operations, LIMITS)).toEqual(operations.slice(0, 100));
    const small = selectBatch(operations, { ...LIMITS, maxBytes: 1000 });
    expect(small.length).toBeGreaterThan(1);
    expect(small).toEqual(operations.slice(0, small.length));
    expect(selectBatch(operations, { ...LIMITS, maxBytes: 1 })).toEqual(operations.slice(0, 1));
  });
});

describe('results for deletions', () => {
  const tombstone = { entityType: 'annotation', annotation: { id: MARK, deleted: true }, reply: null } as never;

  it('is satisfied when somebody else deleted the mark first', () => {
    const deletion = record(deleteBody, { state: 'sent' });
    const result = { opId: deletion.opId, status: 'conflict', sequence: null, revision: null, code: 'entity_deleted', message: null, current: tombstone } as const;
    expect(planResult([deletion], result, 0)).toEqual({ add: [], put: [], remove: [deletion.seq] });
  });

  it('is satisfied when the creation in front of it was refused', () => {
    const create = record(createBody('a'), { state: 'sent' });
    const deletion = record(deleteBody, { baseRevision: null, afterOpId: create.opId });
    const result = { opId: create.opId, status: 'rejected', sequence: null, revision: null, code: 'entity_limit_reached', message: null, current: null } as const;
    expect(planResult([create, deletion], result, 0).remove).toEqual([create.seq, deletion.seq]);
  });

  it('is satisfied when a reply disappeared together with its mark', () => {
    const reply = { entityId: 'reply', parentId: MARK };
    const update = record({ type: 'reply.update', payload: { body: 'edited' } }, { ...reply, state: 'sent' });
    const removal = record({ type: 'reply.delete', payload: {} }, { ...reply, afterOpId: update.opId, baseRevision: null });
    const refused = { opId: update.opId, status: 'rejected', sequence: null, revision: null, code: 'parent_deleted', message: null, current: null } as const;
    expect(planResult([update, removal], refused, 0)).toEqual({ add: [], put: [], remove: [update.seq, removal.seq] });
  });

  it('drops an accepted operation at once when its change was already applied', () => {
    const update = record(updateBody('a'), { state: 'sent' });
    const next = record(resolveBody(true), { baseRevision: null, afterOpId: update.opId });
    const result = { opId: update.opId, status: 'accepted', sequence: 9, revision: 2, code: null, message: null, current: null } as const;
    const settled = planResult([update, next], result, 9);
    expect(settled).toMatchObject({ add: [], put: [{ opId: next.opId, baseRevision: 2 }], remove: [update.seq] });
    expect(planResult([update, next], result, 8)).toMatchObject({ put: [{ opId: update.opId, state: 'acked' }, { opId: next.opId }], remove: [] });
  });

  it('ignores a receipt for an operation that the pull has already settled', () => {
    const result = { opId: 'gone', status: 'accepted', sequence: 4, revision: 2, code: null, message: null, current: null } as const;
    expect(planResult([record(updateBody('a'))], result, 9)).toEqual({ add: [], put: [], remove: [] });
  });
});
