import { useId, useRef, useState } from 'react';
import type { MemberDto } from '../api/contract';
import { useAccount } from '../app/hooks';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';
import { ROLE_LABELS } from '../library/documentFacts';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import styles from './PeopleList.module.css';

interface MemberListProps {
  readonly documentId: string;
  readonly members: readonly MemberDto[];
  readonly isOwner: boolean;
  /** Whether the server can be asked now. If not, the dialog says why. */
  readonly canChange: boolean;
  readonly onRemoved: () => void;
}

export function MemberList({ documentId, members, isOwner, canChange, onRemoved }: MemberListProps) {
  const headingId = useId();
  const ownId = useAccount()?.user.id;
  const [askedAbout, setAskedAbout] = useState<string | null>(null);
  const asked = useRef<HTMLButtonElement>(null);
  return (
    <section className={styles.section}>
      <h3 id={headingId}>People with access</h3>
      <ul className={styles.list} aria-labelledby={headingId}>
        {members.map((member) => (
          <li key={member.userId}>
            <div className={styles.entry}>
              <span className={styles.name}>
                <bdi>{member.displayName}</bdi>
                {member.userId === ownId && ' (you)'}
                <small>{member.username}</small>
              </span>
              <span className={styles.role}>{ROLE_LABELS[member.role]}</span>
              {isOwner && member.role !== 'owner' && (
                <Button
                  aria-label={`Remove access for ${member.displayName}`}
                  aria-expanded={askedAbout === member.userId}
                  disabled={!canChange}
                  onClick={(event) => {
                    asked.current = event.currentTarget;
                    setAskedAbout(askedAbout === member.userId ? null : member.userId);
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
            {askedAbout === member.userId && (
              <RemovalQuestion
                documentId={documentId}
                member={member}
                canChange={canChange}
                onCancel={() => {
                  setAskedAbout(null);
                  asked.current?.focus();
                }}
                onRemoved={() => {
                  setAskedAbout(null);
                  onRemoved();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface RemovalQuestionProps {
  readonly documentId: string;
  readonly member: MemberDto;
  readonly canChange: boolean;
  readonly onCancel: () => void;
  readonly onRemoved: () => void;
}

function RemovalQuestion({ documentId, member, canChange, onCancel, onRemoved }: RemovalQuestionProps) {
  const { online } = useServices();
  const [isRemoving, setIsRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function remove() {
    if (!online) return;
    setIsRemoving(true);
    setProblem(null);
    try {
      await online.api.removeMember(documentId, member.userId);
      onRemoved();
    } catch (error) {
      setProblem(requestMessage(error));
      setIsRemoving(false);
    }
  }

  return (
    <div className={styles.question}>
      <p>
        <bdi>{member.displayName}</bdi> can no longer open or synchronize this document. Marks and replies they have made
        stay in it. A copy they have already downloaded stays on their device.
      </p>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      <div className={styles.answers}>
        <Button onClick={onCancel} disabled={isRemoving}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => void remove()} busy={isRemoving} disabled={!canChange}>
          Remove access
        </Button>
      </div>
    </div>
  );
}
