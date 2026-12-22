import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MissingDocument } from './MissingDocument';
import { useAccount } from './hooks';
import { locateDocument } from './locateDocument';
import { useOnlineUi } from './onlineUi';
import { OpenDocument } from './OpenDocument';
import { documentHref, navigate } from './routes';
import { useServices } from './services';

/** Opens a document by its ID, wherever it is: here, on the server, or under a new ID. */
export function DocumentPage({ documentId }: { readonly documentId: string }) {
  // Outlives the change of address that publishing causes.
  const [justPublishedId, setJustPublishedId] = useState<string | null>(null);
  return (
    <LocatedDocument
      key={documentId}
      documentId={documentId}
      isJustPublished={documentId === justPublishedId}
      onPublished={setJustPublishedId}
    />
  );
}

interface LocatedDocumentProps {
  readonly documentId: string;
  readonly isJustPublished: boolean;
  readonly onPublished: (documentId: string) => void;
}

function LocatedDocument({ documentId, isJustPublished, onPublished }: LocatedDocumentProps) {
  const { local } = useServices();
  const onlineUi = useOnlineUi();
  const accountStore = useAccount()?.store ?? null;
  const location = useLiveQuery(
    // Has to be an async function itself: only then does Dexie observe the reads after the first
    // await, and the page notices that a download has been stored.
    async () => locateDocument(documentId, local, accountStore),
    [documentId, local, accountStore],
  );
  const wasOpenHere = useRef(false);

  useEffect(() => {
    if (location?.kind === 'here') wasOpenHere.current = true;
    if (location?.kind !== 'moved') return;
    // An old bookmark leads to the same place, but then nothing has just happened.
    if (wasOpenHere.current) onPublished(location.documentId);
    navigate(documentHref(location.documentId), { replace: true });
  }, [location, onPublished]);

  switch (location?.kind) {
    case undefined:
    case 'moved':
      return null;
    case 'here':
      return <OpenDocument store={location.store} document={location.document} isJustPublished={isJustPublished} />;
    case 'listed':
    case 'missing': {
      if (!onlineUi) return <MissingDocument />;
      const listed = location.kind === 'listed' ? location.document : null;
      return <onlineUi.SharedDocumentGate documentId={documentId} listed={listed} />;
    }
  }
}
