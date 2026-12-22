import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSyncStatus } from '../app/hooks';
import { libraryHref } from '../app/routes';
import { openPdf, type PdfHandle } from '../pdf/engine';
import { PdfPageView } from '../pdf/PdfPageView';
import type { ProfileStore, ReviewState } from '../storage/profileStore';
import { ReviewCommands } from '../storage/reviewCommands';
import { ExportDialog } from './ExportDialog';

export interface ReviewWorkspaceProps {
  readonly store: ProfileStore;
  readonly documentId: string;
  /** Opens sharing for this document; null where sharing does not exist. */
  readonly onShare: (() => void) | null;
  readonly onSignIn: (() => void) | null;
  /** Messages about the document as a whole, shown below the toolbar. */
  readonly notices: ReactNode;
}

export function ReviewWorkspace({ store, documentId }: ReviewWorkspaceProps) {
  const review = useLiveQuery(() => store.readReview(documentId), [store, documentId]);
  const [pdf, setPdf] = useState<PdfHandle | null>(null);

  useEffect(() => {
    let handle: PdfHandle | null = null;
    let isCurrent = true;
    void (async () => {
      const opened = await openPdf(await store.readFileBytes(documentId));
      if (!isCurrent) return void opened.destroy();
      handle = opened;
      setPdf(opened);
    })();
    return () => {
      isCurrent = false;
      void handle?.destroy();
    };
  }, [store, documentId]);

  return review && pdf ? <Workspace store={store} review={review} pdf={pdf} /> : <p role="status">Opening the document</p>;
}

function Workspace({ store, review, pdf }: { store: ProfileStore; review: ReviewState; pdf: PdfHandle }) {
  const { document, marks, counts } = review;
  const commands = useMemo(() => new ReviewCommands(store), [store]);
  const status = useSyncStatus(document, counts);
  const [selected, setSelected] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  return (
    <main>
      <p>
        <a href={libraryHref}>Library</a> {document.title} <span role="status">{status.label}</span>{' '}
        <button onClick={() => setIsExporting(true)}>Export</button>
      </p>
      <PdfPageView
        pdf={pdf}
        pageIndex={0}
        zoom={1}
        marks={marks}
        selectedMarkId={selected}
        tool="highlight"
        color="yellow"
        onSelectMark={setSelected}
        onCreate={(shape, quote, pageIndex) =>
          void commands.createMark(document.id, { ...shape, quote, pageIndex, color: 'yellow', body: '' })
        }
      />
      {isExporting && <ExportDialog store={store} documentId={document.id} onClose={() => setIsExporting(false)} />}
    </main>
  );
}
