import type { ApiClient } from '../api/client';
import { ApiError, contractError } from '../api/errors';
import type { DocumentScope } from '../storage/documentScope';
import type { OutboxRecord } from '../storage/records';
import { applyResults, BATCH_LIMITS, freezeBatch } from './outbox';
import { toOperation } from './outboxPlan';
import { isoNow, type Clock } from './timing';

export interface PushRequest {
  readonly scope: DocumentScope;
  readonly api: Pick<ApiClient, 'postOperations'>;
  /** Server document ID. It differs from the local one while a document is being published. */
  readonly remoteId: string;
  readonly userId: string;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  /** Called after each answered batch has been recorded. */
  readonly onBatch?: (operations: number) => void;
}

/** The server read the request and will never accept it in this form. */
function isUnacceptable(error: unknown): error is ApiError {
  return error instanceof ApiError && error.kind === 'http' && [400, 413, 422].includes(error.status) && error.code !== 'csrf_invalid';
}

/** Sends batches until nothing is left that may be sent. Failures propagate to the caller. */
export async function pushOutbox(request: PushRequest): Promise<void> {
  const { scope, api, remoteId, userId, clock, signal, onBatch } = request;
  let maxOperations = BATCH_LIMITS.maxOperations;
  for (;;) {
    const batch = await freezeBatch(scope, isoNow(clock), { ...BATCH_LIMITS, maxOperations });
    const [first] = batch;
    if (!first) return;
    try {
      const { results } = await api.postOperations(remoteId, batch.map(toOperation), { signal, actingUserId: userId });
      signal.throwIfAborted();
      const answered = new Set(results.map((result) => result.opId));
      // Without this check a forgotten operation would be sent again immediately, forever.
      if (!batch.every((operation) => answered.has(operation.opId))) throw contractError();
      await applyResults(scope, results);
    } catch (error) {
      if (!isUnacceptable(error)) throw error;
      if (batch.length > 1) {
        // One malformed operation spoils the whole batch. Narrow it down until it is alone.
        maxOperations = Math.ceil(batch.length / 2);
        continue;
      }
      await applyResults(scope, [refusal(first, error)]);
    }
    maxOperations = Math.min(BATCH_LIMITS.maxOperations, maxOperations * 2);
    onBatch?.(batch.length);
  }
}

function refusal(operation: OutboxRecord, error: ApiError): Parameters<typeof applyResults>[1][number] {
  return {
    opId: operation.opId,
    status: 'rejected',
    sequence: null,
    revision: null,
    code: 'invalid_payload',
    message: error.detail,
    current: null,
    replayed: false,
  };
}
