import { useEffect, useState } from 'react';
import type { ConnectionProblem } from '../storage/db';
import { StorageError } from '../storage/errors';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import styles from './AppNotices.module.css';
import { reloadWithUpdate, useOfflineSupport, type OfflineSupport } from './offlineSupport';
import { useServices } from './services';

function useConnectionProblem(): ConnectionProblem | null {
  const { db } = useServices();
  const [problem, setProblem] = useState<ConnectionProblem | null>(null);
  useEffect(() => db.onConnectionProblem(setProblem), [db]);
  return problem;
}

const UPDATE_MESSAGES: Record<NonNullable<OfflineSupport['update']>, string> = {
  ready: 'A new version is ready. Finish what you are typing, then reload to use it.',
  replaced:
    'Another tab switched to a new version. Finish what you are typing, then reload. Until then, exporting and other actions may fail here.',
};

/**
 * Messages about the application itself. They lie above the page instead of moving it, and
 * leave the moment of reloading to the user, who may be in the middle of a sentence.
 */
export function AppNotices() {
  const connectionProblem = useConnectionProblem();
  const { update } = useOfflineSupport();
  // Postponing the offer does not hide that the update has since happened anyway.
  const [postponed, setPostponed] = useState<OfflineSupport['update']>(null);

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
  if (update === null || update === postponed) return null;
  return (
    <div className={styles.notices}>
      <Notice
        tone={update === 'ready' ? 'info' : 'warning'}
        live
        actions={
          <>
            <Button onClick={() => setPostponed(update)}>Later</Button>
            <Button variant="primary" onClick={() => void reloadWithUpdate()}>
              Reload
            </Button>
          </>
        }
      >
        {UPDATE_MESSAGES[update]}
      </Notice>
    </div>
  );
}
