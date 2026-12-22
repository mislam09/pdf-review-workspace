import type { AnnotationShape } from '../../src/domain/model';
import type { ExportMark } from '../../src/export/types';

const DEFAULTS = {
  pageIndex: 0,
  color: 'yellow',
  body: '',
  quote: null,
  resolved: false,
  authorName: 'You',
  createdAt: '2026-01-05T09:00:00.000Z',
  updatedAt: '2026-01-05T09:00:00.000Z',
  pending: false,
  replies: [],
} as const;

/** A complete mark from just the properties a test cares about. */
export function makeMark(
  properties: AnnotationShape & { id: string } & Partial<Omit<ExportMark, 'kind' | 'geometry' | 'id'>>,
): ExportMark {
  return { ...DEFAULTS, ...properties };
}

export const noteAt = (
  id: string,
  x: number,
  y: number,
  properties: Partial<Omit<ExportMark, 'kind' | 'geometry' | 'id'>> = {},
): ExportMark => makeMark({ id, kind: 'note', geometry: { point: [x, y] }, ...properties });
