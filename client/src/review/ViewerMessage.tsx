import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '../ui/Button';
import styles from './ViewerMessage.module.css';

interface ViewerMessageProps {
  /** An error interrupts what a screen reader is saying. */
  readonly tone?: 'info' | 'error';
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly onClose?: () => void;
}

/** A short message over the lower edge of the page. It lets the pointer through to the page. */
export function ViewerMessage({ tone = 'info', children, action, onClose }: ViewerMessageProps) {
  return (
    <div className={styles.position}>
      <div className={styles.message} data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
        <p className={styles.text}>{children}</p>
        {action}
        {onClose && <IconButton size="small" icon={X} label="Close message" onClick={onClose} />}
      </div>
    </div>
  );
}
