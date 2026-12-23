import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileOutput } from 'lucide-react';
import { ApiError } from '../api/errors';
import { requestMessage } from '../app/requestMessage';
import { ExportDialog } from '../review/ExportDialog';
import type { ProfileStore } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';
import styles from './SignOutDialog.module.css';

export type SignOutObstacle =
  /** Changes exist only on this device. */
  | { readonly kind: 'unsynchronized' }
  | { readonly kind: 'failed'; readonly message: string };

export function describeSignOutFailure(error: unknown): string {
  if (error instanceof ApiError && error.kind === 'network') {
    return 'The server cannot be reached. Only the server can end your session, so you are still signed in. Try again when you are connected.';
  }
  return requestMessage(error);
}

interface SignOutDialogProps {
  readonly obstacle: SignOutObstacle;
  readonly store: ProfileStore | null;
  readonly isSigningOut: boolean;
  readonly onSignOut: (discardUnsynchronized: boolean) => void;
  readonly onClose: () => void;
}

export function SignOutDialog({ obstacle, store, isSigningOut, onSignOut, onClose }: SignOutDialogProps) {
  if (obstacle.kind === 'unsynchronized' && store) {
    return <UnsynchronizedDialog store={store} isSigningOut={isSigningOut} onSignOut={onSignOut} onClose={onClose} />;
  }
  return (
    <Dialog
      title="Sign out"
      onClose={onClose}
      busy={isSigningOut}
      isQuestion
      footer={
        <>
          <Button onClick={onClose} disabled={isSigningOut}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onSignOut(false)} busy={isSigningOut}>
            Try again
          </Button>
        </>
      }
    >
      {obstacle.kind === 'failed' && <Notice tone="error">{obstacle.message}</Notice>}
    </Dialog>
  );
}

type UnsynchronizedDialogProps = Omit<SignOutDialogProps, 'obstacle' | 'store'> & { readonly store: ProfileStore };

/** Lists what would be lost, with a way to keep it as a file. */
function UnsynchronizedDialog({ store, isSigningOut, onSignOut, onClose }: UnsynchronizedDialogProps) {
  const entries = useLiveQuery(() => store.listDocuments(), [store]);
  const [exportedId, setExportedId] = useState<string | null>(null);
  // The question is about numbers, so it waits until they are known.
  if (!entries) return null;
  const changed = entries
    .map(({ document, counts }) => ({ document, changes: counts.unsent + counts.refused }))
    .filter(({ changes }) => changes > 0);
  const total = changed.reduce((sum, { changes }) => sum + changes, 0);

  return (
    <Dialog
      title="Sign out and lose changes?"
      width="medium"
      onClose={onClose}
      busy={isSigningOut}
      isQuestion
      footer={
        <>
          <Button onClick={onClose} disabled={isSigningOut}>
            Cancel
          </Button>
          {total === 0 ? (
            <Button variant="primary" onClick={() => onSignOut(false)} busy={isSigningOut}>
              Sign out
            </Button>
          ) : (
            <Button variant="danger" onClick={() => onSignOut(true)} busy={isSigningOut}>
              Discard changes and sign out
            </Button>
          )}
        </>
      }
    >
      {total === 0 ? (
        <p>All changes have reached the server in the meantime. Signing out removes the shared documents from this device.</p>
      ) : (
        <>
          <p>
            Signing out removes the shared documents from this device. {count(total, 'change')}{' '}
            {total === 1 ? 'has' : 'have'} not reached the server and would be lost. Cancel to keep{' '}
            {total === 1 ? 'it' : 'them'}, or export the reviews first.
          </p>
          <ul className={styles.documents}>
            {changed.map(({ document, changes }) => (
              <li key={document.id}>
                <span className={styles.name}>
                  <strong dir="auto">{document.title}</strong>
                  <small>{count(changes, 'change')}</small>
                </span>
                <Button icon={FileOutput} onClick={() => setExportedId(document.id)} disabled={isSigningOut}>
                  Export review
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {exportedId && <ExportDialog store={store} documentId={exportedId} onClose={() => setExportedId(null)} />}
    </Dialog>
  );
}
