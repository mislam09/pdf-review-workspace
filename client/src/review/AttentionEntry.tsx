import { useId, useState, type ReactNode } from 'react';
import type { Viewer } from '../sync/permissions';
import type { AttentionItem, AttentionOptions } from '../sync/project';
import { Button } from '../ui/Button';
import { errorMessage } from '../ui/errorMessage';
import { formatDateTime, formatWhen } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './Attention.module.css';
import { describeAttention, type AttentionDocument, type Version } from './attentionText';
import { LongText } from './LongText';
import { useReview } from './reviewContext';

interface AttentionEntryProps {
  readonly item: AttentionItem;
  /** All changes that need attention, this one included. */
  readonly attention: readonly AttentionItem[];
  readonly markNumber: number | null;
  readonly document: AttentionDocument;
  readonly viewer: Pick<Viewer, 'userId'>;
  /** The page being read, which needs no button that leads to it. */
  readonly currentPage: number;
  readonly onGoToPage: (pageIndex: number) => void;
  /** Called after a decision, with the new mark if there is one. */
  readonly onSettled: (newMarkId: string | null) => void;
}

/** One change the server did not accept, with both versions and the ways to settle it. */
export function AttentionEntry({
  item,
  attention,
  markNumber,
  document,
  viewer,
  currentPage,
  onGoToPage,
  onSettled,
}: AttentionEntryProps) {
  const { documentId, commands } = useReview();
  const [problem, setProblem] = useState<string | null>(null);
  const [isSettling, setIsSettling] = useState(false);
  const id = useId();
  const description = describeAttention(item, markNumber, document, viewer, attention);
  const { heading, explanation, mine, server, waitingReplies, choices } = description;
  const { op, pageIndex, remote, entityType } = item;

  const apply = async (option: keyof AttentionOptions): Promise<string | null> => {
    // The version shown here is the one the decision is about, even if a newer one arrives now.
    const seenRemoteRevision = remote?.revision ?? null;
    switch (option) {
      case 'keepServer':
        return commands.resolveConflict(documentId, op.opId, 'keep', seenRemoteRevision);
      case 'reapply':
        return commands.resolveConflict(documentId, op.opId, 'reapply', seenRemoteRevision);
      case 'restoreAsNew':
        return commands.resolveConflict(documentId, op.opId, 'restoreAsNew', seenRemoteRevision);
      case 'retry':
        await commands.retryRejected(documentId, op.opId);
        return null;
      case 'discard':
        await commands.discardRefused(documentId, op.opId);
        return null;
    }
  };

  const settle = async (option: keyof AttentionOptions) => {
    setIsSettling(true);
    setProblem(null);
    try {
      const newId = await apply(option);
      onSettled(entityType === 'annotation' ? newId : null);
    } catch (error) {
      setProblem(errorMessage(error));
      setIsSettling(false);
    }
  };

  return (
    <li className={styles.entry} data-op-id={op.opId} aria-labelledby={`${id}-heading`}>
      <div className={styles.entryHeading}>
        <h4 id={`${id}-heading`}>{heading}</h4>
        {pageIndex !== null && pageIndex !== currentPage && (
          <Button size="small" variant="quiet" onClick={() => onGoToPage(pageIndex)}>
            Go to page {pageIndex + 1}
          </Button>
        )}
      </div>
      <p>{explanation}</p>
      <VersionText title="Your version" version={mine} />
      {waitingReplies.length > 0 && (
        <div className={styles.version}>
          <h5>Your replies that wait for it</h5>
          {waitingReplies.map((body, index) => (
            <LongText key={index} text={body} />
          ))}
        </div>
      )}
      <VersionText title="On the server" version={server}>
        {server.changedBy !== null && server.changedAt !== null && (
          <p className={styles.details}>
            {server.changedBy},{' '}
            <time dateTime={server.changedAt} title={formatDateTime(server.changedAt)}>
              {formatWhen(server.changedAt)}
            </time>
          </p>
        )}
      </VersionText>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      <ul className={styles.choices} aria-label="Choices">
        {choices.map(({ option, label, consequence }) => (
          <li key={option}>
            <Button busy={isSettling} aria-describedby={`${id}-${option}`} onClick={() => void settle(option)}>
              {label}
            </Button>
            <p id={`${id}-${option}`}>{consequence}</p>
          </li>
        ))}
      </ul>
    </li>
  );
}

function VersionText({ title, version, children }: { title: string; version: Version; children?: ReactNode }) {
  return (
    <div className={styles.version}>
      <h5>{title}</h5>
      {version.text !== null && (version.text === '' ? <p className={styles.details}>No comment</p> : <LongText text={version.text} />)}
      {version.details !== '' && <p className={styles.details}>{version.details}</p>}
      {children}
    </div>
  );
}
