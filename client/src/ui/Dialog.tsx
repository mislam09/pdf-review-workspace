import { useEffect, useId, useRef } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './Button';
import styles from './Dialog.module.css';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons, primary action last. */
  footer?: ReactNode;
  /** When set, the dialog body and footer are a form that submits here. */
  onSubmit?: () => void;
  /** Prevents closing while an operation that cannot be abandoned is running. */
  busy?: boolean;
  width?: 'small' | 'medium';
  /** ID of the text that a screen reader reads out together with the title. */
  descriptionId?: string;
}

/**
 * Modal built on the native <dialog>, which provides focus containment, inert background,
 * Escape handling and focus return. Render it only while it should be open.
 */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  onSubmit,
  busy = false,
  width = 'small',
  descriptionId,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);

  const content = (
    <>
      <div className={styles.body}>{children}</div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </>
  );

  return (
    <dialog
      ref={ref}
      className={width === 'medium' ? `${styles.dialog} ${styles.medium}` : styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        // The parent owns the open state, so the browser must not close the element by itself.
        event.preventDefault();
        if (event.target === ref.current && !busy) onClose();
      }}
    >
      <header className={styles.header}>
        <h2 id={titleId}>{title}</h2>
        <IconButton icon={X} label="Close" onClick={onClose} disabled={busy} />
      </header>
      {onSubmit ? (
        <form
          className={styles.content}
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {content}
        </form>
      ) : (
        <div className={styles.content}>{content}</div>
      )}
    </dialog>
  );
}
