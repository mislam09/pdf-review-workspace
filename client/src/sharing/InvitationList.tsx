import { useId, useState } from 'react';
import type { InvitationDto } from '../api/contract';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';
import { ROLE_LABELS } from '../library/documentFacts';
import { Button } from '../ui/Button';
import { formatDateTime } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './PeopleList.module.css';

interface InvitationListProps {
  readonly documentId: string;
  readonly invitations: readonly InvitationDto[];
  /** Whether the server can be asked now. If not, the dialog says why. */
  readonly canChange: boolean;
  /** Called when the list has to be read again. */
  readonly onChanged: () => void;
}

/** Invitations nobody has used yet. Their links are not known to anyone but the person who copied them. */
export function InvitationList({ documentId, invitations, canChange, onChanged }: InvitationListProps) {
  const { online } = useServices();
  const headingId = useId();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const unused = invitations.filter((invitation) => invitation.status === 'pending');

  async function revoke(invitationId: string) {
    if (!online) return;
    setRevokingId(invitationId);
    setProblem(null);
    try {
      await online.api.revokeInvitation(documentId, invitationId);
    } catch (error) {
      setProblem(requestMessage(error));
    }
    // Also after a failure: the usual reason is that the invitation has just been used.
    onChanged();
    setRevokingId(null);
  }

  return (
    <section className={styles.section}>
      <h3 id={headingId}>Unused invitations</h3>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      {unused.length === 0 ? (
        <p className={styles.none}>None. An invitation leaves this list when it is used, revoked or expired.</p>
      ) : (
        <ul className={styles.list} aria-labelledby={headingId}>
          {unused.map(({ id, role, createdAt, expiresAt }) => (
            <li key={id}>
              <div className={styles.entry}>
                <span className={styles.name} id={`${headingId}-${id}`}>
                  {ROLE_LABELS[role]}
                  <small>
                    Created {formatDateTime(createdAt)}, expires {formatDateTime(expiresAt)}
                  </small>
                </span>
                <Button
                  aria-describedby={`${headingId}-${id}`}
                  onClick={() => void revoke(id)}
                  busy={revokingId === id}
                  disabled={!canChange}
                >
                  Revoke
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
