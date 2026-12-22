import type { NoteDraft } from './drafts';
import { NumberChip } from './NumberChip';
import { useReview } from './reviewContext';
import styles from './NoteComposer.module.css';
import { TextForm } from './TextForm';

interface NoteComposerProps {
  readonly note: NoteDraft;
  /** The number the note will get. */
  readonly number: number;
  readonly onSaved: (markId: string) => void;
  readonly onCancelled: () => void;
}

/** Writes the text of a note that has been placed on the page. Nothing is stored before "Save note". */
export function NoteComposer({ note, number, onSaved, onCancelled }: NoteComposerProps) {
  const { documentId, commands, drafts } = useReview();
  const { pageIndex, point, color, text } = note;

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
      <p className={styles.heading}>
        <NumberChip number={number} color={color} kind="note" />
        <strong>New note</strong> on page {pageIndex + 1}
      </p>
      <TextForm
        label="Comment"
        text={text}
        submitLabel="Save note"
        emptyMessage="Write something before you save the note."
        autoFocus
        onChange={(value) => drafts.changeNote({ text: value })}
        onSubmit={save}
        onCancel={() => {
          drafts.discardNote();
          onCancelled();
        }}
      />
    </section>
  );
}
