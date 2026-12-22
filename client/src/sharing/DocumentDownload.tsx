import { useEffect, useRef, useState } from 'react';
import type { DownloadProgress } from '../api/client';
import { ApiError } from '../api/errors';
import { ProgressBar } from '../app/ProgressBar';
import { requestMessage } from '../app/requestMessage';
import type { OnlineServices } from '../auth/onlineServices';
import { askToKeepStorage } from '../library/storageFacts';
import type { AccountContext } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { formatBytes } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './DocumentDownload.module.css';

type DownloadState =
  | { readonly step: 'running'; readonly progress: DownloadProgress | null }
  | { readonly step: 'cancelled' }
  | { readonly step: 'unavailable' }
  | { readonly step: 'failed'; readonly message: string };

const STARTING: DownloadState = { step: 'running', progress: null };

interface DocumentDownloadProps {
  readonly documentId: string;
  readonly account: AccountContext;
  readonly online: OnlineServices;
}

/** Downloads the document when it appears. Once stored, the page above replaces it by the review. */
export function DocumentDownload({ documentId, account, online }: DocumentDownloadProps) {
  const [state, setState] = useState<DownloadState>(STARTING);
  const [attempt, setAttempt] = useState(0);
  const cancellation = useRef<AbortController | null>(null);
  const { store, user } = account;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    cancellation.current = controller;
    online.library
      .download(store, documentId, {
        signal,
        onProgress: (progress) => setState({ step: 'running', progress }),
      })
      .then(askToKeepStorage, (error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.is(404)) {
          setState({ step: 'unavailable' });
          // The document may still be listed here although it is gone.
          void online.sync.refreshLibrary();
        } else {
          setState({ step: 'failed', message: requestMessage(error) });
        }
      });
    return () => controller.abort();
  }, [online, store, documentId, attempt]);

  function restart() {
    setState(STARTING);
    setAttempt((previous) => previous + 1);
  }

  switch (state.step) {
    case 'running':
      return (
        <div className={styles.download}>
          <p role="status">Downloading to this device</p>
          <ProgressBar
            label="Download progress"
            value={state.progress?.receivedBytes}
            max={state.progress?.totalBytes}
          />
          <p className={styles.amount}>
            {state.progress
              ? `${formatBytes(state.progress.receivedBytes)} of ${formatBytes(state.progress.totalBytes)}`
              : 'Asking the server'}
          </p>
          <Button
            onClick={() => {
              cancellation.current?.abort();
              setState({ step: 'cancelled' });
            }}
          >
            Cancel download
          </Button>
        </div>
      );
    case 'cancelled':
      return (
        <Notice tone="info" live actions={<Button onClick={restart}>Download</Button>}>
          The download was cancelled. Nothing was stored on this device.
        </Notice>
      );
    case 'unavailable':
      return (
        <Notice tone="error" live>
          The server does not offer this document to {user.displayName}. It was deleted, your access was removed, or it
          was shared with another account.
        </Notice>
      );
    case 'failed':
      return (
        <Notice tone="error" live actions={<Button onClick={restart}>Try again</Button>}>
          The document was not downloaded. {state.message}
        </Notice>
      );
  }
}
