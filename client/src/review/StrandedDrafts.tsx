import { useLayoutEffect, useRef, useState } from 'react';
import type { VisibleMark } from '../sync/project';
import { Button } from '../ui/Button';
import { TextArea } from '../ui/Field';
import { findTarget, formKey, type FormDraft } from './drafts';
import { useReview } from './reviewContext';
import styles from './StrandedDrafts.module.css';

/** Forms whose mark or reply does not exist any more, usually because somebody else deleted it. */
export function strandedForms(forms: ReadonlyMap<string, FormDraft>, marks: readonly VisibleMark[]): FormDraft[] {
  return [...forms.values()].filter((form) => findTarget(form, marks) === null && form.text.trim() !== '');
}

interface StrandedDraftsProps {
  readonly forms: readonly FormDraft[];
  /** Called after a text was discarded together with its buttons, one of which has the focus. */
  readonly onSettled: () => void;
}

/** Keeps text on screen that has lost the place it was meant for, until its author has dealt with it. */
export function StrandedDrafts({ forms, onSettled }: StrandedDraftsProps) {
  return forms.map((form) => <StrandedDraft key={formKey(form.kind, form.targetId)} form={form} onSettled={onSettled} />);
}

function StrandedDraft({ form, onSettled }: { form: FormDraft; onSettled: () => void }) {
  const { drafts } = useReview();
  const section = useRef<HTMLElement>(null);
  const [copyResult, setCopyResult] = useState<string | null>(null);
  const what = form.kind === 'reply-edit' ? 'The reply you were editing' : `Mark ${form.markNumber} on page ${form.pageIndex + 1}`;

  // Somebody who was typing stays with the text, instead of pressing keys somewhere else.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) section.current?.querySelector('textarea')?.focus();
  }, []);

  const copy = () =>
    navigator.clipboard.writeText(form.text).then(
      () => setCopyResult('Copied.'),
      () => setCopyResult('The browser did not allow copying. Select the text and copy it yourself.'),
    );

  return (
    <section ref={section} className={styles.draft} aria-label="Unsaved text">
      <p role="alert">{what} was deleted. Your text was not saved.</p>
      <TextArea label="Your text" hideLabel readOnly rows={3} value={form.text} />
      <div className={styles.actions}>
        <Button onClick={() => void copy()}>Copy text</Button>
        <Button
          onClick={() => {
            drafts.discardForm(formKey(form.kind, form.targetId));
            onSettled();
          }}
        >
          Discard text
        </Button>
      </div>
      <p role="status" className={styles.result}>
        {copyResult}
      </p>
    </section>
  );
}
