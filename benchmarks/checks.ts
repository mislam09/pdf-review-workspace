import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { OperationsResponseDto } from '../client/src/api/contract';
import type { Operation } from '../client/src/domain/operations';
import type { Fault } from './connection';
import { queryRow } from './installation';
import type { CanonicalState, Participant } from './participant';
import type { Random } from './random';
import { BATCH_SIZE } from './traffic';
import type { Workload } from './workload';

const ROUNDS = 10;
const EDITS_PER_ROUND = 10;
const REQUEST_LOSS = 0.1;
const RESPONSE_LOSS = 0.25;
/** Far more than needed even with a lost message in every other exchange. */
const MAX_ATTEMPTS = 100;

export interface ConvergenceResult {
  readonly edits: number;
  readonly lostRequests: number;
  readonly lostResponses: number;
  /** Edits that lost against somebody else's, and later ones of the same marks. All are kept on the device. */
  readonly refusedEdits: number;
  readonly acceptedOperations: number;
  readonly marks: number;
  readonly replies: number;
}

/**
 * Two people edit the same few marks at the same time over a network that loses messages. In the
 * end both devices and the server have to hold the same state, and every accepted operation has to
 * have had exactly one effect.
 */
export async function checkConvergence(
  people: readonly [Participant, Participant],
  documentId: string,
  workload: Workload,
  random: Random,
): Promise<ConvergenceResult> {
  const lost: Record<Fault, number> = { 'request lost': 0, 'response lost': 0 };
  const loseMessages = (): Fault | null => {
    const chance = random();
    const fault = chance < REQUEST_LOSS ? 'request lost' : chance < REQUEST_LOSS + RESPONSE_LOSS ? 'response lost' : null;
    if (fault) lost[fault] += 1;
    return fault;
  };

  // Antiforgery tokens and the like are fetched before messages start to get lost.
  for (const person of people) {
    await person.synchronize(documentId);
    person.connection.nextFault = loseMessages;
  }
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const person of people) {
      for (let edit = 0; edit < EDITS_PER_ROUND; edit += 1) await workload.edit(person, documentId);
    }
    await Promise.all(people.map((person) => synchronizeEventually(person, documentId)));
  }
  for (const person of people) person.connection.nextFault = () => null;
  // The first to finish has not seen the last edits of the other yet.
  for (const person of people) await synchronizeEventually(person, documentId);
  for (const person of people) await synchronizeEventually(person, documentId);

  const [first, second] = people;
  const snapshot = await first.api.getSnapshot(documentId);
  const expected = sorted(snapshot);
  assert.deepEqual(sorted(await first.canonicalState(documentId)), expected, 'The first device differs from the server.');
  assert.deepEqual(sorted(await second.canonicalState(documentId)), expected, 'The second device differs from the server.');

  let refusedEdits = 0;
  for (const person of people) {
    const { counts, attention } = await person.review(documentId);
    // Later edits of a mark wait together with the refused one, until somebody decides about it.
    const heldBack = attention.reduce((count, { dependents }) => count + dependents.length, 0);
    assert.equal(counts.unsent + counts.acknowledged, heldBack, 'Something is still waiting to be synchronized.');
    refusedEdits += counts.refused + heldBack;
  }
  assert.ok(lost['response lost'] > 0 && refusedEdits > 0, 'The check met no lost response or no conflict, so it proves little.');
  return {
    edits: people.length * ROUNDS * EDITS_PER_ROUND,
    lostRequests: lost['request lost'],
    lostResponses: lost['response lost'],
    refusedEdits,
    acceptedOperations: await requireOneChangePerOperation(documentId),
    marks: snapshot.annotations.length,
    replies: snapshot.replies.length,
  };
}

export interface DuplicateResult {
  readonly operations: number;
  /** How often the same batch was sent, including the first time. */
  readonly deliveries: number;
}

/** Sends the same operations again, one after another and at the same time. Only one delivery may count. */
export async function checkDuplicates(sender: Participant, documentId: string, workload: Workload): Promise<DuplicateResult> {
  const { pageCount, latestSequence } = await sender.api.getDocument(documentId);
  const operations = Array.from({ length: BATCH_SIZE }, (): Operation => ({
    opId: randomUUID(),
    entityId: randomUUID(),
    expectedRevision: 0,
    type: 'annotation.create',
    payload: workload.newMark(pageCount),
  }));
  const send = (batch: readonly Operation[]) => sender.api.postOperations(documentId, batch);

  const simultaneous = await Promise.all([send(operations), send(operations), send(operations)]);
  const applied = simultaneous.filter(({ results }) => results.every(({ replayed }) => !replayed));
  assert.equal(applied.length, 1, 'Exactly one delivery has to be applied.');
  const later = [await send(operations), await send(operations)];
  for (const response of [...simultaneous, ...later]) assert.deepEqual(outcomes(response), outcomes(simultaneous[0]));

  const document = await sender.api.getDocument(documentId);
  assert.equal(document.latestSequence, latestSequence + BATCH_SIZE, 'Every operation has to count exactly once.');
  await requireOneChangePerOperation(documentId);

  const [original] = operations;
  assert.ok(original?.type === 'annotation.create');
  const altered: Operation = { ...original, payload: { ...original.payload, body: `${original.payload.body} (altered)` } };
  const [refusal] = (await send([altered])).results;
  assert.equal(refusal?.code, 'op_id_reused', 'A known ID with other content has to be refused.');
  return { operations: BATCH_SIZE, deliveries: simultaneous.length + later.length };
}

function outcomes({ results }: OperationsResponseDto) {
  return results.map(({ opId, status, sequence, revision }) => ({ opId, status, sequence, revision }));
}

async function synchronizeEventually(person: Participant, documentId: string): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (await person.trySynchronize(documentId)) return;
  }
  throw new Error(`Synchronization did not get through in ${MAX_ATTEMPTS} attempts.`);
}

function sorted({ annotations, replies }: CanonicalState): CanonicalState {
  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
  return { annotations: annotations.toSorted(byId), replies: replies.toSorted(byId) };
}

/** Asks PostgreSQL directly, without the application in between. Returns the number of operations. */
async function requireOneChangePerOperation(documentId: string): Promise<number> {
  const [latestSequence, changes, distinctOperations, lastChange, acceptedReceipts] = await queryRow(`
    SELECT latest_sequence,
           (SELECT count(*) FROM changes WHERE document_id = documents.id),
           (SELECT count(DISTINCT op_id) FROM changes WHERE document_id = documents.id),
           (SELECT max(sequence) FROM changes WHERE document_id = documents.id),
           (SELECT count(*) FROM operation_receipts WHERE document_id = documents.id AND status = 'accepted')
    FROM documents WHERE id = '${documentId}'`);
  for (const count of [changes, distinctOperations, lastChange, acceptedReceipts]) {
    assert.equal(count, latestSequence, 'Changes, receipts and sequence numbers have to match one to one.');
  }
  return Number(latestSequence);
}
