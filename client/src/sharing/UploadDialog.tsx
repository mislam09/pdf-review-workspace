import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { isAbortError } from '../api/errors';
import type { ServerLimits } from '../api/contract';
import { useAccountActions } from '../app/accountActions';
import { useIsServerReachable, useSession } from '../app/hooks';
import { ReconnectButton } from '../app/ReconnectButton';
import { requestMessage } from '../app/requestMessage';
import { useServices } from '../app/services';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { count, formatBytes } from '../ui/format';
import { Notice } from '../ui/Notice';

const ACCOUNT_NEEDED = {
  anonymous: 'You need an account on this server.',
  expired: 'Your session has ended, so you have to sign in again first.',
};

interface UploadDialogProps {
  readonly document: DocumentRecord;
  readonly onClose: () => void;
  readonly onStarted: () => void;
}

/** Says exactly what leaves this device before anything does, and waits for an explicit yes. */
export function UploadDialog({ document, onClose, onStarted }: UploadDialogProps) {
  const { local, online } = useServices();
  const session = useSession();
  const isReachable = useIsServerReachable();
  const accountActions = useAccountActions();
  const current = useLiveQuery(() => local.getDocument(document.id), [local, document.id]);
  const review = useLiveQuery(() => local.readReview(document.id), [local, document.id]);
  const [isStarting, setIsStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The attempt is on record, so from here on the document shows how it goes.
  const hasStarted = current?.publish != null;
  useEffect(() => {
    if (hasStarted) onStarted();
  }, [hasStarted, onStarted]);

  // What will be uploaded has to be complete the first time it is read.
  if (!review) return null;

  async function upload() {
    if (!online) return;
    setIsStarting(true);
    setProblem(null);
    try {
      await online.publisher.publish(document.id);
    } catch (error) {
      if (!isAbortError(error)) setProblem(requestMessage(error));
      setIsStarting(false);
    }
  }

  const needsAccount = session?.status === 'anonymous' || session?.status === 'expired';
  const tooLarge = describeExcess(document, session?.limits ?? null);
  const canUpload = session?.status === 'signed-in' && isReachable && tooLarge === null;

  return (
    <Dialog
      title="Share document"
      width="medium"
      onClose={onClose}
      busy={isStarting}
      isQuestion
      footer={
        <>
          <Button onClick={onClose} disabled={isStarting}>
            Cancel
          </Button>
          {needsAccount ? (
            <Button variant="primary" onClick={() => accountActions?.signIn()} disabled={!isReachable}>
              Sign in
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void upload()} busy={isStarting} disabled={!canUpload}>
              Upload and share
            </Button>
          )}
        </>
      }
    >
      <p>
        <strong dir="auto">{document.title}</strong> is stored only on this device. Sharing uploads the original PDF
        {describeReview(review.marks)} to the server at <strong>{location.host}</strong>. Changes you make later
        are sent there as well.
      </p>
      <p>
        Only you can open it on the server until you invite somebody. To work on it on another device, sign in there with
        the same account.
      </p>
      <p>Editing pauses during the upload. Afterwards the document stays available offline.</p>
      {needsAccount && <p>{ACCOUNT_NEEDED[session.status]} Nothing is uploaded by signing in.</p>}
      {!isReachable && (
        <Notice tone="warning" live actions={<ReconnectButton />}>
          The server cannot be reached. You can upload the document when the connection is back.
        </Notice>
      )}
      {tooLarge && <Notice tone="error">{tooLarge}</Notice>}
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
    </Dialog>
  );
}

function describeReview(marks: readonly { readonly replies: readonly unknown[] }[]): string {
  if (marks.length === 0) return '';
  const replies = marks.reduce((sum, mark) => sum + mark.replies.length, 0);
  const withReplies = replies === 0 ? '' : ` with ${count(replies, 'reply', 'replies')}`;
  return ` and ${count(marks.length, 'mark')}${withReplies}`;
}

/** A server can be configured with lower limits than the ones for local documents. */
function describeExcess({ sizeBytes, pageCount }: DocumentRecord, limits: ServerLimits | null): string | null {
  if (!limits) return null;
  if (sizeBytes > limits.maxFileBytes) {
    return `This document is ${formatBytes(sizeBytes)} large. The server accepts files up to ${formatBytes(limits.maxFileBytes)}.`;
  }
  if (pageCount > limits.maxPages) {
    return `This document has ${count(pageCount, 'page')}. The server accepts up to ${count(limits.maxPages, 'page')}.`;
  }
  return null;
}
