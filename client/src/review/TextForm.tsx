import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { LIMITS } from '../domain/model';
import { Button } from '../ui/Button';
import { errorMessage } from '../ui/errorMessage';
import { TextArea } from '../ui/Field';
import styles from './TextForm.module.css';

/** From this length on, the form shows how much room is left. */
const COUNTER_FROM = LIMITS.maxBodyLength * 0.9;

interface TextFormProps {
  readonly label: 'Comment' | 'Reply';
  readonly text: string;
  readonly submitLabel: string;
  /** Shown when the form is submitted empty; null where empty text is allowed. */
  readonly emptyMessage: string | null;
  /** Something the writer should know before saving. */
  readonly notice?: ReactNode;
  readonly autoFocus: boolean;
  readonly onChange: (text: string) => void;
  /** Resolves once the text is stored. If it rejects, the form stays as it is and shows why. */
  readonly onSubmit: () => Promise<void>;
  readonly onCancel: () => void;
}

/** The form for every text of a review. What is typed is kept by the owner, not in here. */
export function TextForm({
  label,
  text,
  submitLabel,
  emptyMessage,
  notice,
  autoFocus,
  onChange,
  onSubmit,
  onCancel,
}: TextFormProps) {
  const form = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!autoFocus) return;
    const field = form.current?.querySelector('textarea');
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [autoFocus]);

  // The focus shows only the field. In a small drawer the buttons would stay below the edge.
  useEffect(() => {
    if (autoFocus || problem !== null) form.current?.scrollIntoView({ block: 'nearest' });
  }, [autoFocus, problem]);

  const submit = async () => {
    if (isSaving) return;
    // With the focus on the field, a screen reader reads the problem, which describes it.
    const showProblem = (message: string) => {
      setProblem(message);
      form.current?.querySelector('textarea')?.focus();
    };
    if (emptyMessage !== null && text.trim() === '') return showProblem(emptyMessage);
    setIsSaving(true);
    setProblem(null);
    try {
      await onSubmit();
    } catch (error) {
      showProblem(errorMessage(error));
    } finally {
      setIsSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCancel();
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      ref={form}
      className={styles.form}
      noValidate
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {notice}
      <TextArea
        label={label}
        rows={3}
        value={text}
        error={problem}
        hint={text.length >= COUNTER_FROM ? describeLength(text.length) : undefined}
        onChange={(event) => {
          setProblem(null);
          onChange(event.target.value);
        }}
      />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" busy={isSaving}>
          {submitLabel}
        </Button>
        <Button onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function describeLength(length: number): string {
  return `${length.toLocaleString()} of ${LIMITS.maxBodyLength.toLocaleString()} characters`;
}
