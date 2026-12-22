import { useEffect, useState } from 'react';
import type { InvitationPreviewDto } from '../api/contract';
import { ApiError } from '../api/errors';
import { useAccountActions } from '../app/accountActions';
import { useAccount, useSession } from '../app/hooks';
import { PageFrame } from '../app/PageFrame';
import { usePageTitle } from '../app/pageTitle';
import { requestMessage } from '../app/requestMessage';
import { documentHref, hideInvitationToken, libraryHref, navigate } from '../app/routes';
import { useServices } from '../app/services';
import type { SharedLibrary } from '../auth/sharedLibrary';
import type { AccountContext } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { formatDateTime } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './InvitationPage.module.css';

/**
 * Accepting an invitation. The token lives only in this component's state: it leaves the
 * address at once and is neither stored nor logged. The account dialogs open above this page,
 * so it is still here after signing in.
 */
export function InvitationPage({ linkToken }: { readonly linkToken: string | null }) {
  const [token, setToken] = useState(linkToken);
  // Another link was opened in the same tab.
  if (linkToken !== null && linkToken !== token) setToken(linkToken);
  useEffect(() => {
    if (linkToken !== null) hideInvitationToken();
  }, [linkToken]);
  usePageTitle('Invitation');

  return (
    <PageFrame>
      <h1>Invitation</h1>
      {token === null ? <TokenGone /> : <Invitation key={token} token={token} />}
    </PageFrame>
  );
}

function TokenGone() {
  return (
    <>
      <p>
        Open the invitation link again. For your protection it is removed from the address after it has been read, so
        reloading this page is not enough.
      </p>
      <LibraryLink />
    </>
  );
}

function Invitation({ token }: { readonly token: string }) {
  const { online } = useServices();
  const session = useSession();
  const account = useAccount();
  const accountActions = useAccountActions();
  if (!online || !session || !accountActions) return null;

  if (session.status === 'signed-in' && account) {
    return <InvitationDetails key={account.user.id} token={token} account={account} library={online.library} />;
  }
  if (session.status === 'unknown') return <p role="status">Contacting the server</p>;
  if (session.status === 'offline') {
    return (
      <Notice
        tone="warning"
        live
        actions={
          <Button onClick={() => void online.retryNow().catch((error: unknown) => console.error('Trying again failed', error))}>
            Try again
          </Button>
        }
      >
        The server at {location.host} cannot be reached. The invitation is still here when the connection is back.
      </Notice>
    );
  }
  return (
    <>
      <p>
        Somebody invited you to review a document on this server, {location.host}. Sign in to see which one, or create an
        account if you have none here.
      </p>
      <div className={styles.actions}>
        <Button variant="primary" onClick={() => accountActions.signIn('sign-in')}>
          Sign in
        </Button>
        <Button onClick={() => accountActions.signIn('create')}>Create account</Button>
      </div>
    </>
  );
}

interface InvitationDetailsProps {
  readonly token: string;
  readonly account: AccountContext;
  readonly library: SharedLibrary;
}

function InvitationDetails({ token, account, library }: InvitationDetailsProps) {
  const { online } = useServices();
  const [preview, setPreview] = useState<InvitationPreviewDto | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [isAccepting, setIsAccepting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    online.api.previewInvitation(token, { signal: controller.signal }).then(
      (answer) => {
        if (!controller.signal.aborted) setPreview(answer);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setFailure(describeFailure(error));
      },
    );
    return () => controller.abort();
  }, [online, token, attempt]);

  async function accept() {
    setIsAccepting(true);
    setFailure(null);
    try {
      const { document } = await library.acceptInvitation(account.store, token);
      navigate(documentHref(document.id), { replace: true });
    } catch (error) {
      setFailure(describeFailure(error));
      setIsAccepting(false);
    }
  }

  function tryAgain() {
    setFailure(null);
    setAttempt((previous) => previous + 1);
  }

  if (failure) {
    return (
      <>
        <Notice tone="error" live actions={failure.canRetry ? <Button onClick={tryAgain}>Try again</Button> : undefined}>
          {failure.message}
        </Notice>
        <LibraryLink />
      </>
    );
  }
  if (!preview) return <p role="status">Reading the invitation</p>;
  return (
    <>
      <dl className={styles.facts}>
        <dt>Document</dt>
        <dd dir="auto">{preview.documentTitle}</dd>
        <dt>Owner</dt>
        <dd>
          <bdi>{preview.ownerName}</bdi>
        </dd>
        {!preview.alreadyMember && (
          <>
            <dt>Your role</dt>
            <dd>
              {preview.role === 'reviewer'
                ? 'Reviewer: you can add marks and replies'
                : 'Viewer: you can read and export, but not add marks'}
            </dd>
            <dt>Valid until</dt>
            <dd>{formatDateTime(preview.expiresAt)}</dd>
          </>
        )}
        <dt>Your account</dt>
        <dd>
          <bdi>{account.user.displayName}</bdi> ({account.user.username})
        </dd>
      </dl>
      {preview.alreadyMember && preview.documentId ? (
        <>
          <p>You already have access to this document, so the invitation is not used up.</p>
          <p>
            <a href={documentHref(preview.documentId)}>Open the document</a>
          </p>
        </>
      ) : (
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => void accept()} disabled={isAccepting}>
            Accept invitation
          </Button>
        </div>
      )}
    </>
  );
}

interface Failure {
  readonly message: string;
  readonly canRetry: boolean;
}

const FINAL_FAILURES: Readonly<Record<string, string>> = {
  invitation_invalid: 'This invitation link is not valid. Check that you opened the whole link, or ask the owner for a new one.',
  invitation_expired: 'This invitation has expired. Invitations are valid for seven days. Ask the owner for a new one.',
  invitation_revoked: 'The owner revoked this invitation. Ask the owner for a new one if you still need access.',
  invitation_used: 'This invitation has already been used. Each link works for one person, so ask the owner for a new one.',
};

function describeFailure(error: unknown): Failure {
  const final = error instanceof ApiError ? FINAL_FAILURES[error.code] : undefined;
  return final ? { message: final, canRetry: false } : { message: requestMessage(error), canRetry: true };
}

function LibraryLink() {
  return (
    <p>
      <a href={libraryHref}>Go to your documents</a>
    </p>
  );
}
