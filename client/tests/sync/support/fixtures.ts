import { randomUUID } from 'node:crypto';
import { onTestFinished } from 'vitest';
import type { AnnotationShape } from '../../../src/domain/model';
import { openReviewDb, type ReviewDb } from '../../../src/storage/db';
import { timeOrderedIds } from '../../../src/storage/ids';
import type { StoreEnvironment } from '../../../src/storage/profileStore';
import type { NewMark } from '../../../src/storage/reviewCommands';

export async function openTestDb(name: string = randomUUID()): Promise<ReviewDb> {
  const db = await openReviewDb(name);
  onTestFinished(() => db.close());
  return db;
}

/** Every call is a little later than the one before, so the order of events is visible. */
export function tickingEnvironment(newId: () => string = timeOrderedIds()): StoreEnvironment {
  let time = Date.parse('2026-01-05T09:00:00.000Z');
  return { now: () => new Date((time += 1000)).toISOString(), newId };
}

export function note(body: string, overrides: Partial<Pick<NewMark, 'pageIndex' | 'color'>> = {}): NewMark {
  const shape: AnnotationShape = { kind: 'note', geometry: { point: [100, 200] } };
  return { ...shape, pageIndex: 0, color: 'yellow', body, quote: null, ...overrides };
}

export function highlight(body: string, quote: string): NewMark {
  const shape: AnnotationShape = { kind: 'highlight', geometry: { quads: [[72, 712, 210, 712, 210, 698, 72, 698]] } };
  return { ...shape, pageIndex: 0, color: 'green', body, quote };
}
