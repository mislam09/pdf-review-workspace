// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ReviewDrafts, draftsOf, findTarget, formKey } from '../../src/review/drafts';
import { keepUnchangedMarks } from '../../src/review/sameValue';
import type { VisibleMark } from '../../src/sync/project';

function markWith(overrides: Partial<VisibleMark> = {}): VisibleMark {
  const mark = {
    id: 'mark-1',
    kind: 'note',
    geometry: { point: [100, 200] },
    number: 1,
    pageIndex: 0,
    color: 'yellow',
    body: 'Original text',
    quote: null,
    resolved: false,
    authorName: 'You',
    createdAt: '2026-01-05T09:00:00.000Z',
    updatedAt: '2026-01-05T09:00:00.000Z',
    pending: false,
    isMine: true,
    needsAttention: false,
    revision: 3,
    permissions: { edit: true, delete: true, resolve: true, reply: true },
    replies: [],
    ...overrides,
  };
  return mark as VisibleMark;
}

const key = formKey('comment', 'mark-1');
const formOf = (drafts: ReviewDrafts) => drafts.getState().forms.get(key);

/** Whether the browser would ask before it closes the tab. */
function warnsBeforeLeaving(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('ReviewDrafts', () => {
  it('keeps text and revision when a form is opened a second time', () => {
    const drafts = new ReviewDrafts();
    drafts.openComment(markWith());
    drafts.changeForm(key, 'My new text');
    drafts.openComment(markWith({ body: 'Changed elsewhere', revision: 7 }));
    expect(formOf(drafts)).toMatchObject({ text: 'My new text', original: 'Original text', seenRevision: 3 });
  });

  it('brings back the text that was discarded last', () => {
    const drafts = new ReviewDrafts();
    drafts.openComment(markWith());
    drafts.changeForm(key, 'Half a thought');
    drafts.discardForm(key);
    expect(formOf(drafts)).toBeUndefined();
    drafts.restoreDiscarded();
    expect(formOf(drafts)).toMatchObject({ text: 'Half a thought', seenRevision: 3 });
    expect(drafts.getState().discarded).toBeNull();
  });

  it('offers nothing to restore when nothing was written', () => {
    const drafts = new ReviewDrafts();
    drafts.openComment(markWith());
    drafts.discardForm(key);
    expect(drafts.getState().discarded).toBeNull();
  });

  it('keeps the text of a note while the note is moved', () => {
    const drafts = new ReviewDrafts();
    drafts.placeNote({ pageIndex: 0, point: [10, 10], color: 'blue' });
    drafts.changeNoteText('Look here');
    drafts.placeNote({ pageIndex: 2, point: [30, 40], color: 'blue' });
    expect(drafts.getState().note).toEqual({
      place: { pageIndex: 2, point: [30, 40], color: 'blue' },
      text: 'Look here',
    });
  });

  it('does not touch the place of a note while its text is written, so the page need not be drawn again', () => {
    const drafts = new ReviewDrafts();
    drafts.placeNote({ pageIndex: 0, point: [10, 10], color: 'blue' });
    const place = drafts.getState().note?.place;
    drafts.changeNoteText('Look here');
    expect(drafts.getState().note?.place).toBe(place);
    drafts.changeNoteColor('pink');
    expect(drafts.getState().note).toMatchObject({ place: { color: 'pink' }, text: 'Look here' });
  });

  it('asks before the tab is closed only while there is unsaved text', () => {
    const drafts = draftsOf({ profileId: 'local' }, 'leaving');
    drafts.openComment(markWith());
    expect(warnsBeforeLeaving()).toBe(false);
    drafts.changeForm(key, 'Not saved');
    expect(warnsBeforeLeaving()).toBe(true);
    drafts.finishForm(key);
    expect(warnsBeforeLeaving()).toBe(false);
  });

  it('moves along when the document is published, with revisions counted from the new start', () => {
    const local = new ReviewDrafts();
    local.openComment(markWith());
    local.changeForm(key, 'Written during the upload');
    const shared = new ReviewDrafts();
    shared.adopt(local, [markWith({ revision: 1 })]);
    expect(formOf(shared)).toMatchObject({ text: 'Written during the upload', seenRevision: 1 });
    expect(local.getState().forms.size).toBe(0);
  });

  it('finds out that the reply behind a form is gone', () => {
    const form = { kind: 'reply-edit', targetId: 'reply-1', markId: 'mark-1' } as const;
    expect(findTarget(form, [markWith()])).toBeNull();
    expect(findTarget(form, [])).toBeNull();
  });
});

describe('keepUnchangedMarks', () => {
  it('reuses the objects of marks that are the same', () => {
    const before = [markWith(), markWith({ id: 'mark-2', number: 2 })];
    const after = keepUnchangedMarks(before, [markWith(), markWith({ id: 'mark-2', number: 2, body: 'New' })]);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]?.body).toBe('New');
  });

  it('returns the same list when nothing changed', () => {
    const before = [markWith()];
    expect(keepUnchangedMarks(before, [markWith()])).toBe(before);
    expect(keepUnchangedMarks(before, [])).toEqual([]);
  });
});
