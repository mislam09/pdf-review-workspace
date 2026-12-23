import { useRef, useState } from 'react';
import { useServices } from '../app/services';
import { LIMITS } from '../domain/model';
import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errorMessage';
import { TextField } from '../ui/Field';

interface RenameDialogProps {
  readonly store: ProfileStore;
  readonly document: DocumentRecord;
  readonly onClose: () => void;
}

export function RenameDialog({ store, document, onClose }: RenameDialogProps) {
  const { online } = useServices();
  const [title, setTitle] = useState(document.title);
  const [problem, setProblem] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const isShared = document.mode === 'shared';

  async function save() {
    setIsSaving(true);
    setProblem(null);
    try {
      if (isShared && online) await online.library.rename(store, document.id, title);
      else await store.rename(document.id, title);
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
      setIsSaving(false);
      field.current?.querySelector('input')?.focus();
    }
  }

  return (
    <Dialog
      title="Rename document"
      onClose={onClose}
      onSubmit={() => void save()}
      busy={isSaving}
      footer={
        <>
          <Button onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={isSaving}>
            Rename
          </Button>
        </>
      }
    >
      <div ref={field}>
        <TextField
          label="Title"
          value={title}
          maxLength={LIMITS.maxTitleLength}
          dir="auto"
          autoComplete="off"
          error={problem}
          hint={
            isShared
              ? 'Everyone with access sees the new title. The original file keeps its name.'
              : 'The original file keeps its name.'
          }
          onChange={(event) => setTitle(event.target.value)}
          onFocus={(event) => event.target.select()}
        />
      </div>
    </Dialog>
  );
}
