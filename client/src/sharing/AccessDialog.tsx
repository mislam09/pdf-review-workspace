import { useState } from 'react';
import type { InvitationDto } from '../api/contract';
import { useAccountActions } from '../app/accountActions';
import { useIsServerReachable, useSession } from '../app/hooks';
import { ReconnectButton } from '../app/ReconnectButton';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Notice } from '../ui/Notice';
import styles from './AccessDialog.module.css';
import { InvitationList } from './InvitationList';
import { InviteForm, type CreatedLink } from './InviteForm';
import { MemberList } from './MemberList';
import { useAccessList } from './useAccessList';

/** A link that has been used, revoked or expired must not be passed on. */
function isStillValid({ invitation }: CreatedLink, listed: readonly InvitationDto[]): boolean {
  const current = listed.find(({ id }) => id === invitation.id);
  // A list from before the link was created does not know it yet.
  return current === undefined || current.status === 'pending';
}

/** Who can open a shared document. Only its owner can change that. */
export function AccessDialog({ document, onClose }: { readonly document: DocumentRecord; readonly onClose: () => void }) {
  const isOwner = document.role === 'owner';
  const status = useSession()?.status;
  const isExpired = status === 'expired';
  const isReachable = useIsServerReachable();
  const canAsk = isReachable && status === 'signed-in';
  const accountActions = useAccountActions();
  const { access, problem, reload } = useAccessList(document.id, isOwner, canAsk);
  const [link, setLink] = useState<CreatedLink | null>(null);
  const shownLink = link && isStillValid(link, access?.invitations ?? []) ? link : null;

  function showLink(created: CreatedLink) {
    setLink(created);
    reload();
  }

  return (
    <Dialog title="Share document" width="medium" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <p className={styles.intro}>
        <strong dir="auto">{document.title}</strong> is on the server at {location.host}. To open it on another device, sign
        in there with the same account.
      </p>
      {!isReachable && (
        <Notice tone="warning" live actions={<ReconnectButton />}>
          {access
            ? 'The server cannot be reached. Access can be changed when the connection is back.'
            : 'The server cannot be reached. Who has access is shown here when the connection is back.'}
        </Notice>
      )}
      {isReachable && isExpired && (
        <Notice tone="warning" live actions={<Button onClick={() => accountActions?.signIn()}>Sign in</Button>}>
          Your session has ended. Sign in to see who has access.
        </Notice>
      )}
      {canAsk && problem && (
        <Notice tone="error" live actions={<Button onClick={reload}>Try again</Button>}>
          {problem}
        </Notice>
      )}
      {canAsk && !access && !problem && <p role="status">Loading the list of people</p>}
      {/* Names and invitations are for the signed-in person only, so they leave the screen with the session. */}
      {access && !isExpired && (
        <>
          {isOwner && <InviteForm documentId={document.id} canChange={canAsk} link={shownLink} onCreated={showLink} />}
          <MemberList
            documentId={document.id}
            members={access.members}
            isOwner={isOwner}
            canChange={canAsk}
            onRemoved={reload}
          />
          {isOwner && (
            <InvitationList
              documentId={document.id}
              invitations={access.invitations}
              canChange={canAsk}
              onChanged={reload}
            />
          )}
        </>
      )}
      {!isOwner && (
        <p className={styles.note}>
          Only the owner, <bdi>{document.ownerName}</bdi>, can invite people and remove access.
        </p>
      )}
    </Dialog>
  );
}
