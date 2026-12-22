import { Button } from '../ui/Button';
import type { NoteDraft } from './drafts';
import { NumberChip } from './NumberChip';
import { useReview } from './reviewContext';
import styles from './NoteComposer.module.css';
import { TextForm } from './TextForm';

interface NoteComposerProps {
  readonly note: NoteDraft;
  /** The number the note will get. */
  readonly number: number;
  /** Leads back to the page of the note; null while that page is on screen. */
  readonly onGoToPage: (() => void) | null;
  readonly onSaved: (markId: string) => void;
  readonly onCancelled: () => void;
}

/** Writes the text of a note that has been placed on the page. Nothing is stored before "Save note". */
export function NoteComposer({ note, number, onGoToPage, onSaved, onCancelled }: NoteComposerProps) {
  const { documentId, commands, drafts } = useReview();
  const { place, text } = note;
  const { pageIndex, point, color } = place;

  const save = async () => {
    const markId = await commands.createMark(documentId, {
      kind: 'note',
      geometry: { point },
      pageIndex,
      color,
      body: text,
      quote: null,
    });
    drafts.finishNote();
    onSaved(markId);
  };

  return (
    <section className={styles.composer} aria-label="New note">
      <div className={styles.heading}>
        <NumberChip number={number} color={color} kind="note" />
        <p>
          <strong>New note</strong> on page {pageIndex + 1}
        </p>
        {onGoToPage && (
          <Button size="small" variant="quiet" onClick={onGoToPage}>
            Go to page {pageIndex + 1}
          </Button>
        )}
      </div>
      <TextForm
        // Choosing another spot takes the focus to the page. A new form brings it back to the text.
        key={point.join()}
        label="Comment"
        text={text}
        submitLabel="Save note"
        emptyMessage="Write something before you save the note."
        autoFocus
        onChange={(value) => drafts.changeNoteText(value)}
        onSubmit={save}
        onCancel={() => {
          drafts.discardNote();
          onCancelled();
        }}
      />
    </section>
  );
}
