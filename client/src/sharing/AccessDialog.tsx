import { useState } from 'react';
import { useAccountActions } from '../app/accountActions';
import { useSession } from '../app/hooks';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Notice } from '../ui/Notice';
import styles from './AccessDialog.module.css';
import { InvitationList } from './InvitationList';
import { InviteForm, type CreatedLink } from './InviteForm';
import { MemberList } from './MemberList';
import { useAccessList } from './useAccessList';

/** Who can open a shared document. Only its owner can change that. */
export function AccessDialog({ document, onClose }: { readonly document: DocumentRecord; readonly onClose: () => void }) {
  const isOwner = document.role === 'owner';
  const isSignedIn = useSession()?.status === 'signed-in';
  const accountActions = useAccountActions();
  const { access, problem, reload } = useAccessList(document.id, isOwner, isSignedIn);
  const [link, setLink] = useState<CreatedLink | null>(null);

  function showLink(created: CreatedLink) {
    setLink(created);
    reload();
  }

  /** A link that no longer works must not be passed on. */
  function withdrawLink(revokedId: string) {
    setLink((shown) => (shown?.invitation.id === revokedId ? null : shown));
    reload();
  }

  return (
    <Dialog title="Share document" width="medium" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <p className={styles.intro}>
        <strong dir="auto">{document.title}</strong> is on the server at {location.host}. To open it on another device, sign
        in there with the same account.
      </p>
      {!isSignedIn && (
        <Notice tone="warning" actions={<Button onClick={() => accountActions?.signIn()}>Sign in</Button>}>
          Sign in to see who has access.
        </Notice>
      )}
      {problem && (
        <Notice tone="error" live actions={<Button onClick={reload}>Try again</Button>}>
          {problem}
        </Notice>
      )}
      {isSignedIn && isOwner && <InviteForm documentId={document.id} link={link} onCreated={showLink} />}
      {access ? (
        <>
          <MemberList documentId={document.id} members={access.members} canRemove={isOwner} onRemoved={reload} />
          {isOwner && (
            <InvitationList
              documentId={document.id}
              invitations={access.invitations}
              onRevoked={withdrawLink}
              onOutdated={reload}
            />
          )}
        </>
      ) : (
        isSignedIn && !problem && <p role="status">Loading the list of people</p>
      )}
      {!isOwner && (
        <p className={styles.note}>
          Only the owner, <bdi>{document.ownerName}</bdi>, can invite people and remove access.
        </p>
      )}
    </Dialog>
  );
}
