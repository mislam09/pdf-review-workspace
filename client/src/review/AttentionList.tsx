import { useEffect, useId, useRef, useState } from 'react';
import type { ReviewState } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './Attention.module.css';
import { AttentionEntry } from './AttentionEntry';
import { useReview } from './reviewContext';

/** Changes made on this device that can never be sent, because writing is not allowed any more. */
export function unsendableChanges({ document, counts }: Pick<ReviewState, 'document' | 'counts'>): number {
  const canSend = document.access === 'active' && document.role !== 'viewer';
  return document.mode === 'local' || canSend ? 0 : counts.unsent;
}

export function needsAttention(review: Pick<ReviewState, 'document' | 'counts' | 'attention'>): boolean {
  return review.attention.length > 0 || unsendableChanges(review) > 0;
}

interface AttentionListProps {
  readonly review: ReviewState;
  /** The list was asked for from elsewhere. It then takes the focus, once. */
  readonly isRequested: boolean;
  readonly onShown: () => void;
  readonly currentPage: number;
  readonly onGoToPage: (pageIndex: number) => void;
  readonly onSelectMark: (markId: string, pageIndex: number) => void;
  /** Called when the last entry was settled and this list, which has the focus, goes away. */
  readonly onEmpty: () => void;
  readonly onExport: () => void;
}

export function AttentionList({
  review,
  isRequested,
  onShown,
  currentPage,
  onGoToPage,
  onSelectMark,
  onEmpty,
  onExport,
}: AttentionListProps) {
  const { document, viewer, marks, attention } = review;
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const unsendable = unsendableChanges(review);

  useEffect(() => {
    if (!isRequested) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
    onShown();
  }, [isRequested, onShown]);

  /** A settled entry goes away together with the button that was pressed. */
  const passFocusOn = (isLast: boolean) => (isLast ? onEmpty() : heading.current?.focus());

  const numberOf = (markId: string) => marks.find(({ id }) => id === markId)?.number ?? null;

  return (
    <section className={styles.region} aria-labelledby={headingId}>
      <div className={styles.heading}>
        <h3 id={headingId} ref={heading} tabIndex={-1}>
          Changes need attention
        </h3>
        {attention.length > 0 && <span>{attention.length}</span>}
      </div>
      {unsendable > 0 && (
        <UnsendableChanges
          count={unsendable}
          isRevoked={document.access === 'revoked'}
          onExport={onExport}
          onDiscarded={() => passFocusOn(true)}
        />
      )}
      {attention.length > 0 && (
        <ul className={styles.entries}>
          {attention.map((item) => (
            <AttentionEntry
              key={item.op.opId}
              item={item}
              attention={attention}
              markNumber={numberOf(item.op.parentId ?? item.op.entityId)}
              document={document}
              viewer={viewer}
              currentPage={currentPage}
              onGoToPage={onGoToPage}
              onSettled={(newMarkId) => {
                passFocusOn(attention.length === 1 && unsendable === 0);
                if (newMarkId && item.pageIndex !== null) onSelectMark(newMarkId, item.pageIndex);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface UnsendableChangesProps {
  readonly count: number;
  readonly isRevoked: boolean;
  readonly onExport: () => void;
  readonly onDiscarded: () => void;
}

function UnsendableChanges({ count: changes, isRevoked, onExport, onDiscarded }: UnsendableChangesProps) {
  const { documentId, commands } = useReview();
  const [isConfirming, setIsConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const amount = count(changes, 'change');

  const discard = async () => {
    setIsConfirming(false);
    try {
      await commands.discardUnsynchronized(documentId);
      onDiscarded();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  return (
    <div className={styles.entry}>
      <p>
        {isRevoked ? 'You no longer have access to this document on the server' : 'You can now only read this document'}, so{' '}
        {amount} made on this device cannot be sent. {changes === 1 ? 'It is' : 'They are'} still shown here and included in
        exports.
      </p>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      <div className={styles.actions}>
        <Button onClick={onExport}>Export review</Button>
        <Button onClick={() => setIsConfirming(true)}>Discard unsent changes</Button>
      </div>
      {isConfirming && (
        <ConfirmDialog
          title="Discard unsent changes"
          confirmLabel="Discard changes"
          onConfirm={() => void discard()}
          onClose={() => setIsConfirming(false)}
        >
          <p>
            This deletes {amount} from this device.{' '}
            {changes === 1 ? 'Nobody else has it, and it' : 'Nobody else has them, and they'} cannot be recovered.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
