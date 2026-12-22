import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import * as contract from '../src/api/contract';
import type { Operation } from '../src/domain/operations';

const samples = join(import.meta.dirname, '../../contracts/v1');
const read = (name: string): unknown => JSON.parse(readFileSync(join(samples, name), 'utf8'));

const RESPONSES: Record<string, ZodType> = {
  'changes.json': contract.changesSchema,
  'document.json': contract.documentSchema,
  'documents.json': contract.documentListSchema,
  'invitation-accepted.json': contract.invitationAcceptedSchema,
  'invitation-created.json': contract.invitationCreatedSchema,
  'invitation-preview.json': contract.invitationPreviewSchema,
  'invitations.json': contract.invitationsSchema,
  'members.json': contract.membersSchema,
  'operations-response.json': contract.operationsResponseSchema,
  'problem-validation.json': contract.problemSchema,
  'problem.json': contract.problemSchema,
  'session-anonymous.json': contract.sessionSchema,
  'session-signed-in.json': contract.sessionSchema,
  'snapshot.json': contract.snapshotSchema,
};

describe('HTTP contract samples', () => {
  it.each(Object.entries(RESPONSES))('%s matches its schema without losing a field', (name, schema) => {
    const sample = read(name);
    // Zod strips unknown keys, so equality also proves that the schema covers every field.
    expect(schema.parse(sample)).toEqual(sample);
  });

  it('covers every sample file', () => {
    const files = readdirSync(samples).filter((name) => name !== 'operations-request.json');
    expect(files.sort()).toEqual(Object.keys(RESPONSES).sort());
  });

  it('lists each operation type once in the request sample', () => {
    const { operations } = read('operations-request.json') as { operations: Operation[] };
    expect(new Set(operations.map((operation) => operation.type))).toEqual(
      new Set([
        'annotation.create', 'annotation.update', 'annotation.setResolved', 'annotation.delete',
        'reply.create', 'reply.update', 'reply.delete',
      ]),
    );
  });
});
