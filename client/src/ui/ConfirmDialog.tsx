import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';

interface ConfirmDialogProps {
  title: string;
  /** What will happen, and what will be lost. */
  children: ReactNode;
  /** Names the action itself, for example "Delete mark". */
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** Asks before something is lost for good. */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onClose }: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();

  // The dialog is open by now, and Enter should not delete anything before the question was read.
  useEffect(() => cancel.current?.focus(), []);

  return (
    <Dialog
      title={title}
      onClose={onClose}
      descriptionId={descriptionId}
      footer={
        <>
          <Button ref={cancel} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div id={descriptionId}>{children}</div>
    </Dialog>
  );
}
