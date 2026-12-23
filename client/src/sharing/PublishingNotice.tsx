import { useState } from 'react';
import { isAbortError } from '../api/errors';
import { useAccountActions } from '../app/accountActions';
import { useIsServerReachable, usePublishProgress, useSession } from '../app/hooks';
import { ProgressBar } from '../app/ProgressBar';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';
import type { SessionState } from '../auth/sessionState';
import type { PublishRecord } from '../storage/records';
import type { PublishOutcome, PublishProgress } from '../sync/publish';
import { Button } from '../ui/Button';
import { formatBytes } from '../ui/format';
import { Late } from '../ui/Late';
import { Notice } from '../ui/Notice';
import styles from './PublishingNotice.module.css';

interface PublishingNoticeProps {
  readonly documentId: string;
  /** The attempt as it is stored, which is what survives closing the browser. */
  readonly publish: PublishRecord;
}

export function PublishingNotice({ documentId, publish }: PublishingNoticeProps) {
  const publisher = useServices().online?.publisher;
  const accountActions = useAccountActions();
  const progress = usePublishProgress(documentId);
  const session = useSession();
  const isReachable = useIsServerReachable();
  const [problem, setProblem] = useState<string | null>(null);
  if (!publisher || !session) return null;
  // The upload also resumes by itself, which makes an earlier problem history.
  if (progress && problem !== null) setProblem(null);

  function follow(run: Promise<PublishOutcome>, prefix = '') {
    setProblem(null);
    // Being cancelled is not a failure; everything else has to stay visible.
    run.catch((error: unknown) => {
      if (!isAbortError(error)) setProblem(prefix + requestMessage(error));
    });
  }

  const isCancelling = publish.cancelRequested || progress?.step === 'cancelling';
  const cancel = (
    <Button onClick={() => follow(publisher.cancel(documentId), 'It was not cancelled. ')} busy={isCancelling}>
      Cancel upload
    </Button>
  );
  if (progress) {
    return (
      <Notice tone="info" actions={cancel}>
        <Progress progress={progress} />
      </Notice>
    );
  }

  const pause = describePause(publish, session, isReachable);
  const notice = (
    <Notice
      tone="warning"
      live
      actions={
        <>
          {cancel}
          {pause.needs === 'account' ? (
            <Button variant="primary" onClick={() => accountActions?.signIn()}>
              Sign in
            </Button>
          ) : (
            <Button variant="primary" onClick={() => follow(publisher.publish(documentId))}>
              Continue
            </Button>
          )}
        </>
      }
    >
      <strong>{problem === null ? pause.heading : 'Upload paused.'}</strong> {problem ?? pause.reason} Editing continues
      after the upload or when you cancel it.
    </Notice>
  );
  // When an upload succeeds, its progress ends a moment before the document moves to its new place.
  const mayBeDone = publish.stage === 'completing' && !publish.error && problem === null;
  return mayBeDone ? <Late>{notice}</Late> : notice;
}

interface Pause {
  readonly heading: string;
  readonly reason: string;
  readonly needs: 'account' | 'decision';
}

/** Why the upload is not running in this tab. */
function describePause(publish: PublishRecord, session: SessionState, isReachable: boolean): Pause {
  const heading = 'Upload paused.';
  // Without the server, or without the account, cancelling can only undo what is on this device.
  const leftover =
    publish.stage === 'ingesting'
      ? ' If you cancel now, an unfinished copy that only you can see stays on the server until you upload again.'
      : '';
  if (!isReachable) {
    return { heading, reason: `There is no connection to the server.${leftover}`, needs: 'decision' };
  }
  if (session.status === 'anonymous' || session.status === 'expired') {
    return { heading, reason: `You are not signed in.${leftover}`, needs: 'account' };
  }
  if (session.user && session.user.id !== publish.ownerUserId) {
    const reason = `Another account started it. Sign in to that account to continue.${leftover}`;
    return { heading, reason, needs: 'account' };
  }
  if (publish.error) return { heading, reason: publish.error.message, needs: 'decision' };
  return { heading: 'Upload not finished.', reason: 'It may still be running in another tab.', needs: 'decision' };
}

function Progress({ progress }: { readonly progress: PublishProgress }) {
  const { step, sentBytes, totalBytes, acceptedOperations, totalOperations } = progress;
  switch (step) {
    case 'uploading':
      return (
        <ProgressLine
          label="Uploading the PDF"
          amount={sentBytes !== null && totalBytes !== null ? `${formatBytes(sentBytes)} of ${formatBytes(totalBytes)}` : null}
          value={sentBytes}
          max={totalBytes}
        />
      );
    case 'ingesting':
      return (
        <ProgressLine
          label="Sending marks and replies"
          amount={`${acceptedOperations} of ${totalOperations}`}
          value={acceptedOperations}
          max={totalOperations}
        />
      );
    case 'completing':
      return <ProgressLine label="Finishing the upload" amount={null} value={null} max={null} />;
    case 'cancelling':
      return <ProgressLine label="Cancelling the upload" amount={null} value={null} max={null} />;
  }
}

interface ProgressLineProps {
  readonly label: string;
  readonly amount: string | null;
  readonly value: number | null;
  readonly max: number | null;
}

function ProgressLine({ label, amount, value, max }: ProgressLineProps) {
  return (
    <div className={styles.progress}>
      {/* Only the step is announced; reading out every number would never end. */}
      <span role="status">{label}</span>
      {amount && <span className={styles.amount}>{amount}</span>}
      <ProgressBar label={label} value={value} max={max} />
    </div>
  );
}
