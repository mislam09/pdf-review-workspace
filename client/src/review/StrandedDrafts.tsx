import { useState } from 'react';
import type { VisibleMark } from '../sync/project';
import { Button } from '../ui/Button';
import { TextArea } from '../ui/Field';
import { findTarget, formKey, type FormDraft } from './drafts';
import { useReview } from './reviewContext';
import styles from './StrandedDrafts.module.css';

/** Forms whose mark or reply was deleted by somebody else while they were open. */
export function strandedForms(forms: ReadonlyMap<string, FormDraft>, marks: readonly VisibleMark[]): FormDraft[] {
  return [...forms.values()].filter((form) => findTarget(form, marks) === null && form.text.trim() !== '');
}

/** Keeps text on screen that has lost the place it was meant for, until its author has dealt with it. */
export function StrandedDrafts({ forms }: { readonly forms: readonly FormDraft[] }) {
  return forms.map((form) => <StrandedDraft key={formKey(form.kind, form.targetId)} form={form} />);
}

function StrandedDraft({ form }: { form: FormDraft }) {
  const { drafts } = useReview();
  const [copyResult, setCopyResult] = useState<string | null>(null);
  const what = form.kind === 'reply-edit' ? 'The reply you were editing' : `Mark ${form.markNumber} on page ${form.pageIndex + 1}`;

  const copy = () =>
    navigator.clipboard.writeText(form.text).then(
      () => setCopyResult('Copied.'),
      () => setCopyResult('The browser did not allow copying. Select the text and copy it yourself.'),
    );

  return (
    <section className={styles.draft} aria-label="Unsaved text">
      <p role="alert">{what} was deleted while you were writing. Your text was not saved.</p>
      <TextArea label="Your text" hideLabel readOnly rows={3} value={form.text} />
      <div className={styles.actions}>
        <Button onClick={() => void copy()}>Copy text</Button>
        <Button onClick={() => drafts.discardForm(formKey(form.kind, form.targetId))}>Discard text</Button>
      </div>
      <p role="status" className={styles.result}>
        {copyResult}
      </p>
    </section>
  );
}
