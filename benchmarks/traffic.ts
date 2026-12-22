import { gzipSync } from 'node:zlib';
import { LIMITS } from '../client/src/domain/model';
import type { Exchange } from './connection';
import type { Participant } from './participant';
import { describe, sum, type Distribution } from './statistics';
import type { EditKind, Workload } from './workload';

/** The most operations the server accepts in one request. */
export const BATCH_SIZE = LIMITS.maxOperationsPerBatch;

export interface EntityCounts {
  readonly marks: number;
  readonly replies: number;
}

/** Bytes of JSON bodies, and separately of the headers around them. */
export interface OperationTraffic {
  /** POST operations: what the person who edits sends. */
  readonly request: Distribution;
  /** POST operations: the outcome of each operation. */
  readonly response: Distribution;
  /** GET changes by the same person, which follows every POST. */
  readonly ownChanges: Distribution;
  /** GET changes by one other person. */
  readonly readerChanges: Distribution;
  /** Headers of each of these requests together with those of its answer. */
  readonly headers: Distribution;
}

export type EditCounts = Partial<Record<EditKind, number>>;

export interface EditTraffic {
  readonly before: EntityCounts;
  readonly after: EntityCounts;
  readonly edits: Readonly<EditCounts>;
  readonly operations: OperationTraffic;
  /** All marks and replies as one JSON body, taken after every exchange. */
  readonly fullState: Distribution;
  readonly fullStateGzip: Distribution;
}

/**
 * Sends every edit on its own, which is the most expensive way to use the operations protocol. The
 * two people take turns, so each is measured both as author and as reader.
 */
export async function measureEdits(
  people: readonly [Participant, Participant],
  documentId: string,
  workload: Workload,
  editCount: number,
): Promise<EditTraffic> {
  const before = await countEntities(people[0], documentId);
  const edits: EditCounts = {};
  const exchanges: BatchExchanges[] = [];
  const states: string[] = [];
  for (let index = 0; index < editCount; index += 1) {
    const [author, reader] = index % 2 === 0 ? people : [people[1], people[0]];
    const kind = await workload.edit(author, documentId);
    edits[kind] = (edits[kind] ?? 0) + 1;
    exchanges.push(await exchangeBatch(author, reader, documentId));
    states.push(await fullState(author, documentId));
  }
  return { before, after: await countEntities(people[0], documentId), edits, ...summarize(exchanges, states) };
}

/** The other extreme: a full batch of edits made without a connection and sent together. */
export async function measureBatch(
  [author, reader]: readonly [Participant, Participant],
  documentId: string,
  workload: Workload,
): Promise<EditTraffic> {
  const before = await countEntities(author, documentId);
  const edits = await editOffline(author, documentId, workload, BATCH_SIZE);
  const exchange = await exchangeBatch(author, reader, documentId);
  const after = await countEntities(author, documentId);
  return { before, after, edits, ...summarize([exchange], [await fullState(author, documentId)]) };
}

/** Makes edits that all fit into the next request, because none depends on another. */
export async function editOffline(
  participant: Participant,
  documentId: string,
  workload: Workload,
  editCount: number,
): Promise<EditCounts> {
  const edits: EditCounts = {};
  for (let index = 0; index < editCount; index += 1) {
    const kind = await workload.edit(participant, documentId, { independent: true });
    edits[kind] = (edits[kind] ?? 0) + 1;
  }
  return edits;
}

async function fullState(participant: Participant, documentId: string): Promise<string> {
  return JSON.stringify(await participant.canonicalState(documentId));
}

export interface BatchExchanges {
  readonly push: Exchange;
  readonly ownPull: Exchange;
  readonly readerPull: Exchange;
}

/** The author sends what is waiting; afterwards the reader fetches it. */
export async function exchangeBatch(author: Participant, reader: Participant, documentId: string): Promise<BatchExchanges> {
  author.connection.takeExchanges();
  reader.connection.takeExchanges();
  await author.synchronize(documentId);
  await reader.synchronize(documentId);
  const [push, ownPull, ...more] = author.connection.takeExchanges();
  const [readerPull, ...evenMore] = reader.connection.takeExchanges();
  if (!push || !ownPull || !readerPull || more.length + evenMore.length > 0) {
    throw new Error('Expected one POST and one GET by the author and one GET by the reader.');
  }
  requireRequest(push, 'POST', 'operations');
  requireRequest(ownPull, 'GET', 'changes');
  requireRequest(readerPull, 'GET', 'changes');
  return { push, ownPull, readerPull };
}

function requireRequest(exchange: Exchange, method: string, endpoint: string): void {
  if (exchange.method !== method || !exchange.path.endsWith(`/${endpoint}`)) {
    throw new Error(`Expected ${method} ${endpoint} instead of ${exchange.method} ${exchange.path}.`);
  }
}

function summarize(
  exchanges: readonly BatchExchanges[],
  states: readonly string[],
): Pick<EditTraffic, 'operations' | 'fullState' | 'fullStateGzip'> {
  return {
    operations: {
      request: describe(exchanges.map(({ push }) => push.requestBytes)),
      response: describe(exchanges.map(({ push }) => push.responseBytes)),
      ownChanges: describe(exchanges.map(({ ownPull }) => ownPull.responseBytes)),
      readerChanges: describe(exchanges.map(({ readerPull }) => readerPull.responseBytes)),
      headers: describe(exchanges.flatMap(({ push, ownPull, readerPull }) => [push, ownPull, readerPull].map(({ headerBytes }) => headerBytes))),
    },
    fullState: describe(states.map((state) => Buffer.byteLength(state))),
    fullStateGzip: describe(states.map((state) => gzipSync(state).byteLength)),
  };
}

/** All JSON that the operations protocol moved, for the author and one reader together. */
export function totalBytes({ request, response, ownChanges, readerChanges }: OperationTraffic): number {
  return sum([request.total, response.total, ownChanges.total, readerChanges.total]);
}

export async function countEntities(participant: Participant, documentId: string): Promise<EntityCounts> {
  const { annotations, replies } = await participant.canonicalState(documentId);
  return { marks: annotations.length, replies: replies.length };
}
