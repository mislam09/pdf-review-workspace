import { useId, useLayoutEffect, useRef } from 'react';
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
  /** The dialog asks for a decision. A screen reader then reads out its text together with the title. */
  isQuestion?: boolean;
}

/** A field that can be typed in or chosen from. Of a group of radio buttons, only the chosen one takes the focus. */
const FIELD = 'input:not([type="radio"]), input:checked, select, textarea';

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
  isQuestion = false,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const footerButtons = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();

  // A layout effect, because only that one is undone while the element is still on the page.
  // Once it is gone, closing it does not give the focus back to the control that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // Left alone, the browser focuses the first control, which is the Close button. The first
    // button below the text is the harmless one.
    const start = body.current?.querySelector<HTMLElement>(FIELD) ?? footerButtons.current?.querySelector('button');
    start?.focus();
    return () => dialog.close();
  }, []);

  const content = (
    <>
      <div ref={body} id={bodyId} className={styles.body}>
        {children}
      </div>
      {footer && (
        <div ref={footerButtons} className={styles.footer}>
          {footer}
        </div>
      )}
    </>
  );

  return (
    <dialog
      ref={ref}
      className={width === 'medium' ? `${styles.dialog} ${styles.medium}` : styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={isQuestion ? bodyId : undefined}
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
