import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useServices } from '../app/services';
import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';

interface DeleteDialogProps {
  readonly store: ProfileStore;
  readonly document: DocumentRecord;
  readonly onClose: () => void;
}

/** Deletes a shared document from the server, for its owner and for everybody else. */
export function DeleteDialog({ store, document, onClose }: DeleteDialogProps) {
  const { online } = useServices();
  const unsynchronized = useLiveQuery(() => store.unsynchronizedCount(document.id), [store, document.id]);
  const [problem, setProblem] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  if (!online || unsynchronized === undefined) return null;
  const { library } = online;
  const discardUnsynchronized = unsynchronized > 0;

  async function remove() {
    setIsDeleting(true);
    setProblem(null);
    try {
      const result = await library.delete(store, document.id, { discardUnsynchronized });
      if (result.removed) return onClose();
      setProblem('This document was changed a moment ago. Read the numbers again before you delete it.');
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setIsDeleting(false);
  }

  return (
    <Dialog
      title="Delete for everyone"
      onClose={onClose}
      busy={isDeleting}
      isQuestion
      footer={
        <>
          <Button onClick={onClose} disabled={isDeleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void remove()} busy={isDeleting}>
            Delete for everyone
          </Button>
        </>
      }
    >
      <p>
        <strong dir="auto">{document.title}</strong>
      </p>
      <p>
        The PDF and every mark and reply in it are deleted from the server and from this device. Nobody can open it there
        any more, and this cannot be undone.
      </p>
      <p>Copies that other people have already downloaded stay on their devices.</p>
      {discardUnsynchronized && (
        <Notice tone="warning">
          {count(unsynchronized, 'change')} on this device {unsynchronized === 1 ? 'has' : 'have'} not reached the server.{' '}
          {unsynchronized === 1 ? 'It is' : 'They are'} deleted as well.
        </Notice>
      )}
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
    </Dialog>
  );
}
