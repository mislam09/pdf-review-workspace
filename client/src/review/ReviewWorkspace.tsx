import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSyncStatus } from '../app/hooks';
import { useServices } from '../app/services';
import type { ProfileStore, ReviewState } from '../storage/profileStore';
import { LOCAL_PROFILE } from '../storage/records';
import { ReviewCommands } from '../storage/reviewCommands';
import type { SyncStatus } from '../sync/status';
import { Button } from '../ui/Button';
import { errorMessage } from '../ui/errorMessage';
import { Late } from '../ui/Late';
import { Notice } from '../ui/Notice';
import { useKeptFocus } from '../ui/useKeptFocus';
import { useAnnouncer } from './Announcer';
import { needsAttention } from './AttentionList';
import { draftsOf } from './drafts';
import { ExportDialog } from './ExportDialog';
import { downloadOriginal } from './exportActions';
import { describeOpeningProblem } from './openingProblem';
import { ReviewContext } from './reviewContext';
import { ReviewScreen } from './ReviewScreen';
import styles from './ReviewWorkspace.module.css';
import { OpeningPanel, StatePanel } from './StatePanel';
import { SyncStatusPanel } from './SyncStatusPanel';
import { TopBar } from './TopBar';
import { useLiveReview } from './useLiveReview';
import { useOpenPdf } from './useOpenPdf';

export interface ReviewWorkspaceProps {
  readonly store: ProfileStore;
  readonly documentId: string;
  /** Opens sharing for this document; null where sharing does not exist. */
  readonly onShare: (() => void) | null;
  readonly onSignIn: (() => void) | null;
  /** Messages about the document as a whole, shown below the toolbar. */
  readonly notices: ReactNode;
}

/** The review page of one document stored on this device. */
export function ReviewWorkspace({ store, documentId, ...shell }: ReviewWorkspaceProps) {
  const { live, retry } = useLiveReview(store, documentId);
  useKeptFocus();

  switch (live.status) {
    case 'loading':
      return <OpeningPanel />;
    case 'missing':
      // A document that was just published or removed is missing only until the page around notices.
      return (
        <Late>
          <StatePanel standalone heading="This document is not on this device">
            It may have been removed here, or the link comes from another browser or account.
          </StatePanel>
        </Late>
      );
    case 'failed':
      return (
        <StatePanel standalone heading="The review could not be read" actions={<Button onClick={retry}>Try again</Button>}>
          {errorMessage(live.error)}
        </StatePanel>
      );
    case 'ready':
      return <OpenReview key={documentId} store={store} review={live.review} {...shell} />;
  }
}

interface OpenReviewProps extends Omit<ReviewWorkspaceProps, 'documentId'> {
  readonly review: ReviewState;
}

function OpenReview({ store, review, onShare, onSignIn, notices }: OpenReviewProps) {
  const { document, counts, marks } = review;
  const { id: documentId, title, mode, publishKey } = document;
  const { online } = useServices();
  const status = useSyncStatus(document, counts);
  const { opening, retry } = useOpenPdf(store, documentId);
  const [isExporting, setIsExporting] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isAttentionRequested, setIsAttentionRequested] = useState(false);
  const { announce, announcer } = useAnnouncer();
  const [downloadProblem, setDownloadProblem] = useState<string | null>(null);

  const drafts = draftsOf(store, documentId);
  const context = useMemo(
    () => ({ documentId, mode, drafts, announce, commands: new ReviewCommands(store) }),
    [documentId, mode, drafts, announce, store],
  );

  // Publishing replaces a local document with a shared one. What was being written moves along.
  useEffect(() => {
    if (publishKey !== null) drafts.adopt(draftsOf({ profileId: LOCAL_PROFILE }, publishKey), marks);
  }, [drafts, publishKey, marks]);

  const download = async () => {
    setDownloadProblem(null);
    try {
      await downloadOriginal(store, document);
    } catch (error) {
      setDownloadProblem(errorMessage(error));
    }
  };

  const retrySync = () => {
    online?.retryNow(documentId).catch((error: unknown) => console.error('Synchronizing again failed', error));
  };

  const startExport = () => setIsExporting(true);
  const endAttentionRequest = useCallback(() => setIsAttentionRequested(false), []);
  // The wrapper collapses while the application has nothing to say about this document.
  const allNotices = (
    <div className={styles.notices}>
      {notices}
      {downloadProblem && (
        <Notice tone="error" live actions={<Button onClick={() => setDownloadProblem(null)}>Close</Button>}>
          {downloadProblem}
        </Notice>
      )}
    </div>
  );

  return (
    <ReviewContext value={context}>
      <div className={styles.workspace}>
        <TopBar
          title={title}
          status={
            <SyncStatusPanel
              status={status}
              onRetry={online && canRetry(status, review) ? retrySync : null}
              onSignIn={onSignIn}
              onShowAttention={
                // The list is part of the open document, so there is nothing to show without one.
                needsAttention(review) && opening.status === 'open'
                  ? () => {
                      setIsDrawerOpen(true);
                      setIsAttentionRequested(true);
                    }
                  : null
              }
            />
          }
          onShare={onShare}
          onDownloadOriginal={() => void download()}
          onExport={startExport}
        />
        {opening.status === 'open' ? (
          <ReviewScreen
            review={review}
            pdf={opening.pdf}
            notices={allNotices}
            isDrawerOpen={isDrawerOpen}
            onDrawerChange={setIsDrawerOpen}
            isAttentionRequested={isAttentionRequested}
            onAttentionShown={endAttentionRequest}
            onExport={startExport}
          />
        ) : (
          <>
            {opening.status === 'failed' ? (
              <>
                {allNotices}
                <StatePanel heading="The document could not be displayed" actions={<Button onClick={retry}>Try again</Button>}>
                  {describeOpeningProblem(opening.error)}
                </StatePanel>
              </>
            ) : (
              // Without the notices, which would be read out here and once more with the open document.
              <OpeningPanel />
            )}
          </>
        )}
        {announcer}
      </div>
      {isExporting && <ExportDialog store={store} documentId={documentId} onClose={() => setIsExporting(false)} />}
    </ReviewContext>
  );
}

/** Whether another attempt right now could change the state, instead of a decision or a sign-in. */
function canRetry({ state, nextRetryAt }: SyncStatus, review: ReviewState): boolean {
  const isFailure = state === 'attention' && !needsAttention(review) && review.document.access === 'active';
  return state === 'offline' || nextRetryAt !== null || isFailure;
}
