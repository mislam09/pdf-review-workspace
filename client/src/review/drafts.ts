import { useSyncExternalStore } from 'react';
import type { AnnotationColor, PdfPoint } from '../domain/model';
import type { ProfileStore } from '../storage/profileStore';
import type { VisibleMark, VisibleReply } from '../sync/project';

export interface NotePlace {
  readonly pageIndex: number;
  readonly point: PdfPoint;
  readonly color: AnnotationColor;
}

/** A note that has a place on the page but is not stored yet. */
export interface NoteDraft {
  /** Stays the same object while the text is written, so that the page is not drawn again for every letter. */
  readonly place: NotePlace;
  readonly text: string;
}

export type FormKind = 'comment' | 'reply' | 'reply-edit';

/** Text being written about a mark. */
export interface FormDraft {
  readonly kind: FormKind;
  /** The mark, or for 'reply-edit' the reply being edited. */
  readonly targetId: string;
  readonly markId: string;
  readonly text: string;
  /** The text the form started from. */
  readonly original: string;
  /** Revision on screen when the form was opened; a later one contains changes its author has not seen. */
  readonly seenRevision: number;
  /** Where the mark was, to describe the draft in case the mark is deleted meanwhile. */
  readonly markNumber: number;
  readonly pageIndex: number;
  /** Until something is typed, a form that comes into view takes the keyboard focus. */
  readonly isFresh: boolean;
}

export type Discarded =
  | { readonly type: 'note'; readonly note: NoteDraft }
  | { readonly type: 'form'; readonly form: FormDraft };

export interface DraftState {
  readonly note: NoteDraft | null;
  readonly forms: ReadonlyMap<string, FormDraft>;
  /** Text that was given up last. It can be brought back until something else is written. */
  readonly discarded: Discarded | null;
}

export const formKey = (kind: FormKind, targetId: string): string => `${kind}:${targetId}`;
const keyOf = (form: FormDraft): string => formKey(form.kind, form.targetId);

const isUnsaved = (form: FormDraft): boolean => form.text !== form.original && form.text.trim() !== '';

/**
 * Everything that has been typed about one document and not been saved. It lives outside the
 * components, because the text has to outlast them: threads disappear when they are filtered
 * or deleted by somebody else, and the sidebar closes on small screens.
 */
export class ReviewDrafts {
  #state: DraftState = { note: null, forms: new Map(), discarded: null };
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): DraftState => this.#state;

  get hasUnsavedText(): boolean {
    const { note, forms } = this.#state;
    return (note !== null && note.text.trim() !== '') || [...forms.values()].some(isUnsaved);
  }

  /** Starts a note, or moves the one being written to another place. */
  placeNote(place: NotePlace): void {
    this.#change({ note: { place, text: this.#state.note?.text ?? '' }, discarded: null });
  }

  changeNoteText(text: string): void {
    const { note } = this.#state;
    if (note) this.#change({ note: { ...note, text } });
  }

  changeNoteColor(color: AnnotationColor): void {
    const { note } = this.#state;
    if (note) this.#change({ note: { ...note, place: { ...note.place, color } } });
  }

  /** To be called after the note was stored. */
  finishNote(): void {
    this.#change({ note: null });
  }

  discardNote(): void {
    const { note } = this.#state;
    if (note) this.#change({ note: null, discarded: note.text.trim() === '' ? null : { type: 'note', note } });
  }

  openComment(mark: VisibleMark): void {
    this.#open(mark, { kind: 'comment', targetId: mark.id, original: mark.body, seenRevision: mark.revision });
  }

  openReply(mark: VisibleMark): void {
    this.#open(mark, { kind: 'reply', targetId: mark.id, original: '', seenRevision: mark.revision });
  }

  openReplyEdit(mark: VisibleMark, reply: VisibleReply): void {
    this.#open(mark, { kind: 'reply-edit', targetId: reply.id, original: reply.body, seenRevision: reply.revision });
  }

  changeForm(key: string, text: string): void {
    const form = this.#state.forms.get(key);
    if (form) this.#change({ forms: this.#withForm({ ...form, text, isFresh: false }) });
  }

  /** To be called after the text was stored. */
  finishForm(key: string): void {
    this.#change({ forms: this.#withoutForms((form) => keyOf(form) === key) });
  }

  discardForm(key: string): void {
    this.#discardForms((form) => keyOf(form) === key);
  }

  /** Gives up what was being written about a mark that its reader has deleted. */
  discardFormsOfMark(markId: string): void {
    this.#discardForms((form) => form.markId === markId);
  }

  restoreDiscarded(): void {
    const { discarded } = this.#state;
    if (discarded?.type === 'note') this.#change({ note: discarded.note, discarded: null });
    if (discarded?.type === 'form') {
      this.#change({ forms: this.#withForm({ ...discarded.form, isFresh: true }), discarded: null });
    }
  }

  forgetDiscarded(): void {
    this.#change({ discarded: null });
  }

  /**
   * Takes over the drafts of the local document this one was published from. Its marks kept
   * their IDs, but the server counts revisions from the start again. Where the text is still
   * the one the form started from, nothing unseen can be in between.
   */
  adopt(local: ReviewDrafts, marks: readonly VisibleMark[]): void {
    const { note, forms } = local.#state;
    if (!note && forms.size === 0) return;
    const adopted = new Map(this.#state.forms);
    for (const [key, form] of forms) {
      const current = findTarget(form, marks);
      const isCurrent = current !== null && current.text === form.original;
      adopted.set(key, isCurrent ? { ...form, seenRevision: current.revision } : form);
    }
    this.#change({ note: note ?? this.#state.note, forms: adopted });
    local.#change({ note: null, forms: new Map(), discarded: null });
  }

  /** A form that is open already keeps its text and the revision it started from. */
  #open(mark: VisibleMark, form: Pick<FormDraft, 'kind' | 'targetId' | 'original' | 'seenRevision'>): void {
    if (this.#state.forms.has(formKey(form.kind, form.targetId))) return;
    const place = { markId: mark.id, markNumber: mark.number, pageIndex: mark.pageIndex };
    this.#change({ forms: this.#withForm({ ...form, ...place, text: form.original, isFresh: true }), discarded: null });
  }

  #withForm(form: FormDraft): ReadonlyMap<string, FormDraft> {
    return new Map(this.#state.forms).set(keyOf(form), form);
  }

  #withoutForms(matches: (form: FormDraft) => boolean): ReadonlyMap<string, FormDraft> {
    return new Map([...this.#state.forms].filter(([, form]) => !matches(form)));
  }

  #discardForms(matches: (form: FormDraft) => boolean): void {
    const form = [...this.#state.forms.values()].filter(matches).findLast(isUnsaved);
    this.#change({ forms: this.#withoutForms(matches), discarded: form ? { type: 'form', form } : null });
  }

  #change(change: Partial<DraftState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
    updateLeaveWarning();
  }
}

/** What a form refers to as it is now; null when it does not exist any more. */
export function findTarget(
  form: Pick<FormDraft, 'kind' | 'targetId' | 'markId'>,
  marks: readonly VisibleMark[],
): { readonly text: string; readonly revision: number } | null {
  const mark = marks.find(({ id }) => id === form.markId);
  if (!mark) return null;
  if (form.kind === 'comment') return { text: mark.body, revision: mark.revision };
  if (form.kind === 'reply') return { text: '', revision: mark.revision };
  const reply = mark.replies.find(({ id }) => id === form.targetId);
  return reply ? { text: reply.body, revision: reply.revision } : null;
}

/** Drafts by profile and document, kept until the tab is closed so that a visit to the library loses nothing. */
const draftsByDocument = new Map<string, ReviewDrafts>();

export function draftsOf(store: Pick<ProfileStore, 'profileId'>, documentId: string): ReviewDrafts {
  const key = `${store.profileId}/${documentId}`;
  const drafts = draftsByDocument.get(key) ?? new ReviewDrafts();
  draftsByDocument.set(key, drafts);
  return drafts;
}

/**
 * Follows one part of the drafts. Components that read only what they need are not rendered
 * again for every letter typed elsewhere. `read` must return a stable value.
 */
export function useDrafts<Part>(drafts: ReviewDrafts, read: (drafts: ReviewDrafts) => Part): Part {
  return useSyncExternalStore(drafts.subscribe, () => read(drafts));
}

function warnBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/** Closing or reloading the tab is the one way to lose a draft, and only the browser can ask about it. */
function updateLeaveWarning(): void {
  const isNeeded = [...draftsByDocument.values()].some((drafts) => drafts.hasUnsavedText);
  if (isNeeded) window.addEventListener('beforeunload', warnBeforeLeaving);
  else window.removeEventListener('beforeunload', warnBeforeLeaving);
}
