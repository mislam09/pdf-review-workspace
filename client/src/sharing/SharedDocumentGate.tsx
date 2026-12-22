import type { ReactNode } from 'react';
import { useAccountActions } from '../app/accountActions';
import { useAccount, useSession } from '../app/hooks';
import { PageFrame } from '../app/PageFrame';
import { usePageTitle } from '../app/pageTitle';
import { libraryHref } from '../app/routes';
import { useServices } from '../app/services';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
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
      <p>
        <a href={libraryHref}>Go to your documents</a>
      </p>
    </PageFrame>
  );

  if (listed && listed.publishedAt === null) {
    const text =
      'The upload of this document was started on another device and has not finished. Continue it there, or delete the unfinished copy in the list of shared documents.';
    return page(title, text, null);
  }
  switch (session.status) {
    case 'signed-in':
      return (
        <PageFrame>
          <h1 dir="auto">{title}</h1>
          {account && <DocumentDownload key={account.user.id} documentId={documentId} account={account} online={online} />}
          <p>
            <a href={libraryHref}>Go to your documents</a>
          </p>
        </PageFrame>
      );
    case 'unknown':
      return page(title, 'This document is not on this device. Asking the server for it.', null);
    case 'offline':
      return page(
        listed ? title : 'This document is not on this device',
        'It has to be downloaded first, and the server cannot be reached. It opens by itself when the connection is back.',
        <Button onClick={() => void online.retryNow().catch((error: unknown) => console.error('Trying again failed', error))}>
          Try again
        </Button>,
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
