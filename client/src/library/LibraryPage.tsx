import { useCallback, useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FolderOpen } from 'lucide-react';
import { useAccount } from '../app/hooks';
import { PageFrame } from '../app/PageFrame';
import { usePageTitle } from '../app/pageTitle';
import { documentHref, navigate, parseRoute } from '../app/routes';
import { useServices } from '../app/services';
import { Button } from '../ui/Button';
import { count } from '../ui/format';
import { useKeptFocus } from '../ui/useKeptFocus';
import { DocumentSection } from './DocumentSection';
import { EmptyLibrary } from './EmptyLibrary';
import type { Importer } from './importer';
import { ImportStatus } from './ImportStatus';
import styles from './LibraryPage.module.css';
import { SharedDocuments } from './SharedDocuments';
import { askToKeepStorage } from './storageFacts';
import { StorageFooter } from './StorageFooter';
import { useFileDrop } from './useFileDrop';

export function LibraryPage({ importer }: { readonly importer: Importer }) {
  const { local, online } = useServices();
  const account = useAccount();
  const localEntries = useLiveQuery(() => local.listDocuments(), [local]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [announcement, setAnnouncement] = useState('');
  usePageTitle('Documents');
  useKeptFocus();

  const importFiles = useCallback(
    async (files: readonly File[]) => {
      const added = await importer.open(files);
      if (added.length === 0) return;
      askToKeepStorage();
      const [onlyOne] = added;
      const isStillHere = parseRoute(location.hash).name === 'library';
      if (files.length === 1 && onlyOne && isStillHere) navigate(documentHref(onlyOne.id));
      else setAnnouncement(`${count(added.length, 'document')} added.`);
    },
    [importer],
  );
  const isDragging = useFileDrop(importFiles);

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    // Choosing the same file again would otherwise not count as a change.
    event.target.value = '';
    void importFiles(files);
  }

  return (
    <PageFrame width="wide">
      <div className={styles.header}>
        <div>
          <h1>Documents</h1>
          <p className={styles.hint}>Open PDF files, or drop them anywhere on this page. They stay on this device.</p>
        </div>
        <Button variant="primary" icon={FolderOpen} onClick={() => fileInput.current?.click()}>
          Open PDF
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          data-testid="file-input"
          onChange={pick}
        />
      </div>

      <ImportStatus importer={importer} />
      <p role="status" className="visually-hidden">
        {announcement}
      </p>

      {localEntries && (
        <DocumentSection
          heading="On this device"
          store={local}
          entries={localEntries}
          empty={<EmptyLibrary onOpenFile={importFiles} />}
        />
      )}
      {online && <SharedDocuments key={account?.user.id ?? 'none'} account={account} online={online} />}

      <StorageFooter documents={localEntries} />
      {isDragging && (
        <div className={styles.dropArea} aria-hidden="true">
          <p>Drop PDF files to open them</p>
        </div>
      )}
    </PageFrame>
  );
}
