import type { Page } from '@playwright/test';
import { sql } from './stack';

interface StoredMark {
  id: string;
  pageIndex: number;
  kind: string;
  geometry: { quads?: number[][]; quad?: number[]; point?: number[] };
  color: string;
  body: string;
  quote: string | null;
  resolved: boolean;
  revision: number;
  authorId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface StoredReply {
  id: string;
  annotationId: string;
  body: string;
  revision: number;
  authorId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredReview {
  marks: StoredMark[];
  replies: StoredReply[];
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

/** PostgreSQL and the browser write the same moment differently. */
const moment = (time: string) => new Date(time).toISOString();

const pickMark = (mark: StoredMark): StoredMark => {
  const { id, pageIndex, kind, geometry, color, body, quote, resolved, revision, authorId, createdAt, updatedAt } = mark;
  return {
    id, pageIndex, kind, geometry, color, body, quote, resolved, revision, authorId,
    createdAt: moment(createdAt), updatedAt: moment(updatedAt),
  };
};
const pickReply = ({ id, annotationId, body, revision, authorId, createdAt, updatedAt }: StoredReply): StoredReply => ({
  id, annotationId, body, revision, authorId, createdAt: moment(createdAt), updatedAt: moment(updatedAt),
});

/** All rows of one table of the application's database, read without using application code. */
export function readTable<Row>(page: Page, table: string): Promise<Row[]> {
  return page.evaluate(
    (name) =>
      new Promise<Row[]>((resolve, reject) => {
        const opening = indexedDB.open('pdf-review-workspace');
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const database = opening.result;
          const request = database.transaction(name).objectStore(name).getAll();
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            database.close();
            resolve(request.result as Row[]);
          };
        };
      }),
    table,
  );
}

/** Acknowledged state in the browser, without changes that still wait in the outbox. */
export async function clientReview(page: Page, documentId: string): Promise<StoredReview> {
  const ofDocument = (row: { documentId: string }) => row.documentId === documentId;
  const marks = await readTable<StoredMark & { documentId: string }>(page, 'annotations');
  const replies = await readTable<StoredReply & { documentId: string }>(page, 'replies');
  return {
    marks: marks.filter(ofDocument).map(pickMark).sort(byId),
    replies: replies.filter(ofDocument).map(pickReply).sort(byId),
  };
}

/** The last change of the server that the browser has taken over. */
export async function clientCursor(page: Page, documentId: string): Promise<number | undefined> {
  const documents = await readTable<{ id: string; cursor: number }>(page, 'documents');
  return documents.find(({ id }) => id === documentId)?.cursor;
}

/** The last change that the server has accepted. */
export async function serverSequence(documentId: string): Promise<number> {
  const [row] = await sql(`select latest_sequence from documents where id = '${documentId}'`);
  return Number(row?.[0]);
}

export async function outbox(page: Page): Promise<{ opId: string; type: string; state: string; profileId: string }[]> {
  return readTable(page, 'outbox');
}

/** Live marks and replies as PostgreSQL has them. */
export async function serverReview(documentId: string): Promise<StoredReview> {
  const [marks] = await sql(`
    select coalesce(json_agg(json_build_object(
      'id', id, 'pageIndex', page_index, 'kind', kind, 'geometry', geometry, 'color', color, 'body', body,
      'quote', quote, 'resolved', resolved, 'revision', revision, 'authorId', author_id,
      'createdAt', created_at, 'updatedAt', updated_at)), '[]')
    from annotations where document_id = '${documentId}' and not deleted`);
  const [replies] = await sql(`
    select coalesce(json_agg(json_build_object(
      'id', id, 'annotationId', annotation_id, 'body', body, 'revision', revision, 'authorId', author_id,
      'createdAt', created_at, 'updatedAt', updated_at)), '[]')
    from replies where document_id = '${documentId}' and not deleted`);
  return {
    marks: (JSON.parse(marks?.[0] ?? '[]') as StoredMark[]).map(pickMark).sort(byId),
    replies: (JSON.parse(replies?.[0] ?? '[]') as StoredReply[]).map(pickReply).sort(byId),
  };
}

export async function countRows(table: string, condition: string): Promise<number> {
  const [row] = await sql(`select count(*) from ${table} where ${condition}`);
  return Number(row?.[0]);
}
