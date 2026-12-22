import type { OperationResultDto } from '../api/contract';
import { LIMITS, type Annotation, type Reply } from '../domain/model';
import { CommandError } from '../storage/commandError';
import type { DocumentScope } from '../storage/documentScope';
import { toAnnotation, toReply, type OutboxRecord } from '../storage/records';
import { isAnnotation } from './effects';
import {
  markSent,
  planDrop,
  planReapply,
  planRestoreAsNew,
  planResult,
  planRetry,
  selectBatch,
  type BatchLimits,
  type OutboxPlan,
  type Stamp,
} from './outboxPlan';
import type { Viewer } from './permissions';
import { project, type AttentionItem, type AttentionOptions } from './project';

export const BATCH_LIMITS: BatchLimits = {
  maxOperations: LIMITS.maxOperationsPerBatch,
  // A batch has to get through within one request timeout, also on a slow mobile connection.
  maxBytes: 256 * 1024,
};

/** Writes a plan. Must run inside `scope.transact`. */
export async function executePlan(scope: DocumentScope, plan: OutboxPlan): Promise<void> {
  if (plan.remove.length > 0) await scope.deleteOperations(plan.remove);
  for (const operation of plan.put) await scope.putOperation(operation);
  for (const operation of plan.add) await scope.addOperation(operation);
}

/**
 * Chooses the next batch and commits it as sent before anything goes on the network. After
 * a crash the same operations are offered again with the same IDs and payloads.
 */
export function freezeBatch(
  scope: DocumentScope,
  now: string,
  limits: BatchLimits = BATCH_LIMITS,
): Promise<OutboxRecord[]> {
  return scope.transact(async () => {
    const document = await scope.document();
    if (!document || document.role === 'viewer' || document.access === 'revoked') return [];
    const selected = selectBatch(await scope.operations(), limits);
    const batch = markSent(selected, now);
    for (const operation of batch) {
      if (!selected.includes(operation)) await scope.putOperation(operation);
    }
    return batch;
  });
}

/** Whether another batch could be sent right away. */
export function hasSendable(scope: DocumentScope): Promise<boolean> {
  return scope.transact(async () => {
    const document = await scope.document();
    if (!document || document.role === 'viewer' || document.access === 'revoked') return false;
    return selectBatch(await scope.operations(), { ...BATCH_LIMITS, maxOperations: 1 }).length > 0;
  });
}

export interface OutboxCounts {
  /** Not confirmed by the server: queued or on its way. */
  readonly unsent: number;
  /** Accepted by the server, waiting to come back with the next pull. */
  readonly acknowledged: number;
  /** Refused by the server and waiting for a decision. */
  readonly refused: number;
}

export function countOperations(operations: readonly OutboxRecord[]): OutboxCounts {
  let unsent = 0;
  let acknowledged = 0;
  let refused = 0;
  for (const { state } of operations) {
    if (state === 'acked') acknowledged += 1;
    else if (state === 'queued' || state === 'sent') unsent += 1;
    else refused += 1;
  }
  return { unsent, acknowledged, refused };
}

/** Records the server's answer for each operation of a batch. */
export function applyResults(scope: DocumentScope, results: readonly OperationResultDto[]): Promise<void> {
  return scope.transact(async () => {
    const document = await scope.document();
    if (!document) return;
    for (const result of results) {
      const operation = await scope.operationById(result.opId);
      if (!operation) continue;
      const related = await scope.operationsAround(operation.entityId);
      await executePlan(scope, planResult(related, result, document.cursor));
    }
  });
}

interface Settlement {
  readonly viewer: Viewer;
  readonly opId: string;
  readonly stamp: Stamp;
}

/** Loads the attention item an answer refers to and checks that the answer is allowed. */
async function settle(
  scope: DocumentScope,
  { viewer, opId }: Settlement,
  choice: keyof AttentionOptions,
  plan: (item: AttentionItem, related: readonly OutboxRecord[]) => OutboxPlan,
): Promise<void> {
  await scope.transact(async () => {
    const operation = await scope.operationById(opId);
    if (!operation) throw new CommandError('not_found', 'This change was already settled, possibly in another tab.');
    const markId = operation.parentId ?? operation.entityId;
    const operations = await scope.operationsAround(markId);
    const mark = await scope.annotation(markId);
    const { attention } = project({
      viewer,
      annotations: mark ? [toAnnotation(mark)] : [],
      replies: (await scope.repliesTo(markId)).map(toReply),
      operations,
    });
    const item = attention.find((candidate) => candidate.op.opId === opId);
    if (!item?.options[choice]) {
      throw new CommandError('not_available', 'This choice is not available for the change any more.');
    }
    await executePlan(scope, plan(item, operations));
    if (choice === 'keepServer' || choice === 'reapply') await adoptRemote(scope, item.remote);
  });
}

/**
 * Stores the server version a decision was based on. It came with the refusal, so it can be
 * ahead of the change feed. Without this, an edit form opened on the older version would
 * still look current and could overwrite the version the user has just been shown.
 */
async function adoptRemote(scope: DocumentScope, remote: Annotation | Reply | null): Promise<void> {
  if (remote === null || remote.deleted) return;
  const known = isAnnotation(remote) ? await scope.annotation(remote.id) : await scope.reply(remote.id);
  if (known && known.revision >= remote.revision) return;
  if (isAnnotation(remote)) await scope.putAnnotation(remote, remote.revision);
  else await scope.putReply(remote, remote.revision);
  // This version already contains the author's own accepted edits, so they must not be shown on top of it.
  const contained = (await scope.operationsAround(remote.id)).filter(
    ({ entityId, state, ackRevision }) => entityId === remote.id && state === 'acked' && (ackRevision ?? 0) <= remote.revision,
  );
  await scope.deleteOperations(contained.map((operation) => operation.seq));
}

/** Drops a refused change and the edits that depend on it. */
export function discard(scope: DocumentScope, settlement: Settlement): Promise<void> {
  return settle(scope, settlement, 'discard', (item, related) => planDrop(related, item.op));
}

/** Sends a rejected change again as a new operation. */
export function retry(scope: DocumentScope, settlement: Settlement): Promise<void> {
  return settle(scope, settlement, 'retry', (item, related) =>
    planRetry(related, item.op, item.mine, settlement.stamp),
  );
}

export type ConflictChoice = 'keep' | 'reapply' | 'restoreAsNew';

/**
 * Settles a conflict the way the user decided. `seenRemoteRevision` is the revision of the
 * server version they compared with: if it changed in the meantime they have to look again.
 * Returns the ID of the recreated mark or reply for 'restoreAsNew', otherwise null.
 */
export async function resolveConflict(
  scope: DocumentScope,
  settlement: Settlement & { readonly seenRemoteRevision: number | null },
  choice: ConflictChoice,
): Promise<string | null> {
  const { stamp, seenRemoteRevision } = settlement;
  if (choice === 'keep') {
    await settle(scope, settlement, 'keepServer', (item, related) => planDrop(related, item.op));
    return null;
  }
  if (choice === 'reapply') {
    await settle(scope, settlement, 'reapply', (item, related) => {
      if (item.remote?.revision !== seenRemoteRevision) {
        throw new CommandError('changed_again', 'The server version changed again. Compare it once more before you decide.');
      }
      return planReapply(related, item.op, item.mine, stamp);
    });
    return null;
  }
  const entityId = stamp.newId();
  await settle(scope, settlement, 'restoreAsNew', ({ op, mine }, related) => {
    if (mine === null) throw new Error('A deletion cannot be restored');
    return planRestoreAsNew(related, op, mine, entityId, stamp);
  });
  return entityId;
}
