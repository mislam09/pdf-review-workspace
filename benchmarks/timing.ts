import type { Participant } from './participant';
import { describe, type Distribution } from './statistics';
import { BATCH_SIZE, countEntities, editOffline, exchangeBatch, type EntityCounts } from './traffic';
import type { Workload } from './workload';

export const PULL_SIZE = 200;
/** The first requests are slower because .NET compiles their code. They are made but not counted. */
export const WARM_UP_REPETITIONS = 3;

export interface BatchTiming {
  /** Every batch adds marks, so the document grows while the times are taken. */
  readonly before: EntityCounts;
  readonly after: EntityCounts;
  readonly requestBytes: Distribution;
  readonly applyMs: Distribution;
}

/** Times how long it takes until the server has applied and answered a full batch of mixed edits. */
export async function measureBatches(
  [author, reader]: readonly [Participant, Participant],
  documentId: string,
  workload: Workload,
  repetitions: number,
): Promise<BatchTiming> {
  const sendBatch = async () => {
    await editOffline(author, documentId, workload, BATCH_SIZE);
    return (await exchangeBatch(author, reader, documentId)).push;
  };
  for (let index = 0; index < WARM_UP_REPETITIONS; index += 1) await sendBatch();
  const before = await countEntities(author, documentId);
  const pushes = [];
  for (let index = 0; index < repetitions; index += 1) pushes.push(await sendBatch());
  return {
    before,
    after: await countEntities(author, documentId),
    requestBytes: describe(pushes.map(({ requestBytes }) => requestBytes)),
    applyMs: describe(pushes.map(({ elapsedMs }) => elapsedMs)),
  };
}

export interface PullTiming {
  /** GET with 200 changes. */
  readonly changesMs: Distribution;
  readonly changesBytes: number;
  /** GET of the complete state, which a device needs once per document. */
  readonly snapshotMs: Distribution;
  readonly snapshotBytes: number;
  /** GET when there is nothing new. */
  readonly emptyBytes: number;
}

export async function measurePulls(reader: Participant, documentId: string, repetitions: number): Promise<PullTiming> {
  const { latestSequence } = await reader.api.getChanges(documentId, 0, 1);
  const pull = async (after: number) => {
    const { changes } = await reader.api.getChanges(documentId, after, PULL_SIZE);
    if (changes.length !== latestSequence - after) throw new Error(`Unexpected number of changes: ${changes.length}.`);
  };
  const changes = await repeat(reader, repetitions, () => pull(latestSequence - PULL_SIZE));
  const snapshot = await repeat(reader, repetitions, async () => void (await reader.api.getSnapshot(documentId)));
  const empty = await repeat(reader, 1, () => pull(latestSequence));
  return {
    changesMs: changes.elapsedMs,
    changesBytes: changes.bytes,
    snapshotMs: snapshot.elapsedMs,
    snapshotBytes: snapshot.bytes,
    emptyBytes: empty.bytes,
  };
}

/** Makes the same request several times. Its size may not change in between. */
async function repeat(
  { connection }: Participant,
  repetitions: number,
  request: () => Promise<void>,
): Promise<{ elapsedMs: Distribution; bytes: number }> {
  for (let index = 0; index < WARM_UP_REPETITIONS; index += 1) await request();
  connection.takeExchanges();
  for (let index = 0; index < repetitions; index += 1) await request();
  const exchanges = connection.takeExchanges();
  const bytes = describe(exchanges.map(({ responseBytes }) => responseBytes));
  if (exchanges.length !== repetitions || bytes.min !== bytes.max) throw new Error('The repeated answers differ.');
  return { elapsedMs: describe(exchanges.map(({ elapsedMs }) => elapsedMs)), bytes: bytes.max };
}
