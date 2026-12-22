import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Notice } from '../ui/Notice';
import styles from './DraftForm.module.css';
import { formKey, type FormDraft } from './drafts';
import { LongText } from './LongText';
import { useReview } from './reviewContext';
import { TextForm } from './TextForm';

interface DraftFormProps {
  readonly draft: FormDraft;
  /** The stored text as it is now. */
  readonly currentText: string;
  /** Called after the form has left the page, to put the focus somewhere sensible. */
  readonly onClosed: () => void;
}

/** Edits one text of a thread: the comment, a reply that exists, or a new reply. */
export function DraftForm({ draft, currentText, onClosed }: DraftFormProps) {
  const { documentId, commands, drafts, announce } = useReview();
  const key = formKey(draft.kind, draft.targetId);
  const { kind, targetId, text, seenRevision } = draft;
  const label = kind === 'comment' ? 'Comment' : 'Reply';

  const save = async () => {
    // The revision from when the form was opened: it tells the server which text this one replaces.
    if (kind === 'comment') await commands.updateMark(documentId, targetId, { body: text }, seenRevision);
    else if (kind === 'reply') await commands.createReply(documentId, targetId, text);
    else await commands.updateReply(documentId, targetId, text, seenRevision);
    // Rendered at once, because the button that takes over the focus appears only then.
    flushSync(() => drafts.finishForm(key));
    onClosed();
    announce(`${label} saved on this device.`);
  };

  return (
    <TextForm
      label={label}
      text={text}
      submitLabel={kind === 'reply' ? 'Send reply' : 'Save'}
      emptyMessage={kind === 'comment' ? null : 'Write something before you send the reply.'}
      notice={kind !== 'reply' && currentText !== draft.original && <NewerText text={currentText} />}
      autoFocus={draft.isFresh}
      onChange={(value) => drafts.changeForm(key, value)}
      onSubmit={save}
      onCancel={() => {
        flushSync(() => drafts.discardForm(key));
        onClosed();
      }}
    />
  );
}

/** Shown when the text changed in another place after the form was opened. */
function NewerText({ text }: { text: string }): ReactNode {
  const { mode } = useReview();
  return (
    <Notice tone="warning" live>
      <p>This text was changed in another place while you were writing. It now reads:</p>
      <blockquote className={styles.newer}>{text === '' ? <p>No comment</p> : <LongText text={text} />}</blockquote>
      <p>
        Saving replaces it with yours.
        {mode === 'shared' && ' If it was changed on another device, you are asked to choose first.'}
      </p>
    </Notice>
  );
}
