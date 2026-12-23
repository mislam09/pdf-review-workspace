import type { ReactNode } from 'react';
import { useAccountActions } from '../app/accountActions';
import { useAccount, useSession } from '../app/hooks';
import { PageFrame } from '../app/PageFrame';
import { usePageTitle } from '../app/pageTitle';
import { ReconnectButton } from '../app/ReconnectButton';
import { useServices } from '../app/services';
import { LibraryLink } from '../app/StandaloneLink';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { useKeptFocus } from '../ui/useKeptFocus';
import { DocumentDownload } from './DocumentDownload';

interface SharedDocumentGateProps {
  readonly documentId: string;
  /** What the document list says about it, or null if it is not in the list. */
  readonly listed: DocumentRecord | null;
}

/**
 * Stands in for a document that is not on this device. Fetches it if the account can, and
 * otherwise says what is missing. The document takes over as soon as it has been stored.
 */
export function SharedDocumentGate({ documentId, listed }: SharedDocumentGateProps) {
  const { online } = useServices();
  const session = useSession();
  const account = useAccount();
  const accountActions = useAccountActions();
  const title = listed?.title ?? 'Document';
  usePageTitle(title);
  useKeptFocus();
  if (!online || !session) return null;

  const signIn = (
    <Button variant="primary" onClick={() => accountActions?.signIn()}>
      Sign in
    </Button>
  );
  const page = (heading: string, text: string, action: ReactNode) => (
    <PageFrame>
      <h1 dir="auto">{heading}</h1>
      <p>{text}</p>
      {action && <div>{action}</div>}
      <LibraryLink />
    </PageFrame>
  );

  if (listed && listed.publishedAt === null) {
    const text =
      'The server holds an unfinished copy of this document that only you can see. If its upload was started on another device, continue it there. Otherwise delete the copy in the list of shared documents.';
    return page(title, text, null);
  }
  switch (session.status) {
    case 'signed-in':
      return (
        <PageFrame>
          <h1 dir="auto">{title}</h1>
          {account && <DocumentDownload key={account.user.id} documentId={documentId} account={account} online={online} />}
          <LibraryLink />
        </PageFrame>
      );
    case 'unknown':
      return page(title, 'This document is not on this device. Asking the server for it.', null);
    case 'offline':
      return page(
        listed ? title : 'This document is not on this device',
        'It has to be downloaded first, and the server cannot be reached. It opens by itself when the connection is back.',
        <ReconnectButton />,
      );
    case 'expired':
      return page(
        listed ? title : 'This document is not on this device',
        'It has to be downloaded first, and your session has ended. Sign in to continue.',
        signIn,
      );
    case 'anonymous':
      return page(
        'This document is not on this device',
        'If it belongs to your account or was shared with you, sign in to open it. A document that was never shared can only be opened in the browser where it is stored.',
        signIn,
      );
  }
}
