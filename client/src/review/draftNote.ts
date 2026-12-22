import type { PageMark } from '../pdf/overlayLayout';
import type { VisibleMark } from '../sync/project';
import type { NotePlace } from './drafts';

/** Stands in for an ID on the page while the note is not stored. */
export const DRAFT_NOTE_ID = 'draft-note';

/** Marks are numbered by page and then by age, so a new one comes after all others of its page. */
export function numberOfNewMark(marks: readonly Pick<VisibleMark, 'pageIndex'>[], pageIndex: number): number {
  return marks.filter((mark) => mark.pageIndex <= pageIndex).length + 1;
}

/** Shows the note being written at its place, with the number it will get. */
export function withDraftNote(marks: readonly VisibleMark[], place: NotePlace | null): readonly PageMark[] {
  if (!place) return marks;
  const { pageIndex, point, color } = place;
  const draft: PageMark = {
    id: DRAFT_NOTE_ID,
    kind: 'note',
    geometry: { point },
    pageIndex,
    color,
    resolved: false,
    number: numberOfNewMark(marks, pageIndex),
  };
  return [...marks, draft];
}
