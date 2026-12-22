import { useEffect, useState } from 'react';
import { ReviewWorkspace } from '../review/ReviewWorkspace';
import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { useAccountActions } from './accountActions';
import { useOnlineUi } from './onlineUi';
import { usePageTitle } from './pageTitle';
import { RevokedNotice } from './RevokedNotice';
import { useServices } from './services';

interface OpenDocumentProps {
  readonly store: ProfileStore;
  readonly document: DocumentRecord;
  readonly isJustPublished: boolean;
}

/** The review of a document that is on this device, with everything the application adds around it. */
export function OpenDocument({ store, document, isJustPublished }: OpenDocumentProps) {
  const { id, access, publish } = document;
  const { online } = useServices();
  const onlineUi = useOnlineUi();
  const account = useAccountActions();
  const [isSharing, setIsSharing] = useState(false);

  usePageTitle(document.title);
  useEffect(() => {
    store.touchLastOpened(id).catch((error: unknown) => console.error('The time of opening was not recorded', error));
  }, [store, id]);
  useEffect(() => {
    online?.sync.setActiveDocument(id);
    return () => online?.sync.setActiveDocument(null);
  }, [online, id]);

  const canShare = onlineUi !== null && access === 'active' && publish === null;
  return (
    <>
      <ReviewWorkspace
        store={store}
        documentId={id}
        onShare={canShare ? () => setIsSharing(true) : null}
        onSignIn={account && (() => account.signIn())}
        notices={
          <>
            {onlineUi && publish && <onlineUi.PublishingNotice documentId={id} publish={publish} />}
            {onlineUi && isJustPublished && <onlineUi.PublishedNotice onInvite={() => setIsSharing(true)} />}
            {access === 'revoked' && <RevokedNotice store={store} document={document} />}
          </>
        }
      />
      {onlineUi && isSharing && (
        <onlineUi.ShareDialog document={document} onClose={() => setIsSharing(false)} onUploadStarted={() => setIsSharing(false)} />
      )}
    </>
  );
}
