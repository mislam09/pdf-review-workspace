import { CloudCheck, CloudOff, HardDrive, LogIn, RefreshCw, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { SyncStateName, SyncStatus } from '../sync/status';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import styles from './SyncStatusPanel.module.css';

const ICONS: Record<SyncStateName, LucideIcon> = {
  local: HardDrive,
  offline: CloudOff,
  syncing: RefreshCw,
  current: CloudCheck,
  attention: TriangleAlert,
  signin: LogIn,
};

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

interface SyncStatusPanelProps {
  readonly status: SyncStatus;
  /** Tries again at once; null when waiting is not the problem. */
  readonly onRetry: (() => void) | null;
  readonly onSignIn: (() => void) | null;
  /** Leads to the list of changes that need a decision; null when there are none. */
  readonly onShowAttention: (() => void) | null;
}

/** The synchronization status of the toolbar, with the reason and the way out one press away. */
export function SyncStatusPanel({ status, onRetry, onSignIn, onShowAttention }: SyncStatusPanelProps) {
  const Icon = ICONS[status.state];
  const canSignIn = status.state === 'signin' ? onSignIn : null;
  const hasActions = canSignIn ?? onShowAttention ?? onRetry;
  return (
    <Popover
      trigger={(props) => (
        <span role="status" data-testid="sync-status" data-state={status.state} className={styles.status}>
          <button type="button" className={styles.trigger} title={status.detail} {...props}>
            <Icon size={16} aria-hidden="true" />
            <span className={styles.label}>{status.label}</span>
          </button>
        </span>
      )}
    >
      {(close) => (
        <div className={styles.details}>
          <p className={styles.heading}>{status.label}</p>
          <p>{status.detail}</p>
          {status.nextRetryAt !== null && (
            <p className={styles.next}>Next attempt at {time.format(status.nextRetryAt)}.</p>
          )}
          {hasActions && (
            <div className={styles.actions}>
              {onShowAttention && (
                <Button
                  onClick={() => {
                    close();
                    onShowAttention();
                  }}
                >
                  Show changes
                </Button>
              )}
              {canSignIn && (
                <Button
                  variant="primary"
                  onClick={() => {
                    close();
                    canSignIn();
                  }}
                >
                  Sign in
                </Button>
              )}
              {onRetry && <Button onClick={onRetry}>Retry now</Button>}
            </div>
          )}
        </div>
      )}
    </Popover>
  );
}
