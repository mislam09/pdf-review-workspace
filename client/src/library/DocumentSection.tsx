import { useId, useState, type ReactNode } from 'react';
import { documentHref, navigate } from '../app/routes';
import { useOnlineUi } from '../app/onlineUi';
import { downloadOriginal } from '../review/exportActions';
import { ExportDialog } from '../review/ExportDialog';
import type { LibraryEntry, ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { errorMessage } from '../ui/errorMessage';
import { Notice } from '../ui/Notice';
import { DeleteDialog } from './DeleteDialog';
import type { DocumentAction } from './documentActions';
import { DocumentRow } from './DocumentRow';
import styles from './DocumentSection.module.css';
import { RemoveDialog } from './RemoveDialog';
import { RenameDialog } from './RenameDialog';

interface DocumentSectionProps {
  readonly heading: string;
  readonly store: ProfileStore;
  readonly entries: readonly LibraryEntry[];
  /** Shown between the heading and the list. */
  readonly notice?: ReactNode;
  /** Shown instead of the list while it has no entries. */
  readonly empty: ReactNode;
}

/** One group of documents, with the dialogs that its menus open. */
export function DocumentSection({ heading, store, entries, notice, empty }: DocumentSectionProps) {
  const headingId = useId();
  const [dialog, setDialog] = useState<{ action: DocumentAction; document: DocumentRecord } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  function act(action: DocumentAction, document: DocumentRecord) {
    setProblem(null);
    if (action !== 'download') return setDialog({ action, document });
    downloadOriginal(store, document).catch((error: unknown) => setProblem(errorMessage(error)));
  }

  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.heading}>
        {heading}
      </h2>
      {notice}
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      {entries.length > 0 ? (
        <ul className={styles.list} aria-labelledby={headingId}>
          {entries.map((entry) => (
            <DocumentRow key={entry.document.id} entry={entry} onAction={act} />
          ))}
        </ul>
      ) : (
        empty
      )}
      {dialog && <ActionDialog {...dialog} store={store} onClose={() => setDialog(null)} />}
    </section>
  );
}

interface ActionDialogProps {
  readonly action: DocumentAction;
  readonly document: DocumentRecord;
  readonly store: ProfileStore;
  readonly onClose: () => void;
}

function ActionDialog({ action, document, store, onClose }: ActionDialogProps) {
  const onlineUi = useOnlineUi();
  switch (action) {
    case 'rename':
      return <RenameDialog store={store} document={document} onClose={onClose} />;
    case 'export':
      return <ExportDialog store={store} documentId={document.id} onClose={onClose} />;
    case 'remove':
      return <RemoveDialog store={store} document={document} onClose={onClose} onRemoved={onClose} />;
    case 'delete':
      return <DeleteDialog store={store} document={document} onClose={onClose} />;
    case 'share':
      // The upload is shown, and can be cancelled, in the document itself.
      return (
        onlineUi && (
          <onlineUi.ShareDialog document={document} onClose={onClose} onUploadStarted={() => navigate(documentHref(document.id))} />
        )
      );
    case 'download':
      return null;
  }
}
