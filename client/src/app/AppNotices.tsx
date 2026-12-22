import { useEffect, useState } from 'react';
import type { ConnectionProblem } from '../storage/db';
import { StorageError } from '../storage/errors';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import styles from './AppNotices.module.css';
import { reloadWithUpdate, useOfflineSupport } from './offlineSupport';
import { useServices } from './services';

function useConnectionProblem(): ConnectionProblem | null {
  const { db } = useServices();
  const [problem, setProblem] = useState<ConnectionProblem | null>(null);
  useEffect(() => db.onConnectionProblem(setProblem), [db]);
  return problem;
}

/**
 * Messages about the application itself. They lie above the page instead of moving it, and
 * leave the moment of reloading to the user, who may be in the middle of a sentence.
 */
export function AppNotices() {
  const connectionProblem = useConnectionProblem();
  const { updateReady } = useOfflineSupport();
  const [isPostponed, setIsPostponed] = useState(false);

  // The old code cannot reach the database any more, which makes the plain update notice moot.
  if (connectionProblem) {
    return (
      <div className={styles.notices}>
        <Notice tone="error" live actions={<Button onClick={() => location.reload()}>Reload</Button>}>
          {new StorageError(connectionProblem).message} Nothing you change now would be saved.
        </Notice>
      </div>
    );
  }
  if (!updateReady || isPostponed) return null;
  return (
    <div className={styles.notices}>
      <Notice
        tone="info"
        live
        actions={
          <>
            <Button onClick={() => setIsPostponed(true)}>Later</Button>
            <Button variant="primary" onClick={() => void reloadWithUpdate()}>
              Reload
            </Button>
          </>
        }
      >
        A new version is ready. Finish what you are typing, then reload to use it.
      </Notice>
    </div>
  );
}
