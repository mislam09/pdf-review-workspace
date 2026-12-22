import type { ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import styles from './Notice.module.css';

interface NoticeProps {
  tone: 'info' | 'warning' | 'error';
  children: ReactNode;
  actions?: ReactNode;
  /** Announce when it appears. Leave off for text that is part of the initial content. */
  live?: boolean;
}

const ICONS = { info: Info, warning: TriangleAlert, error: CircleAlert };

export function Notice({ tone, children, actions, live = false }: NoticeProps) {
  const Icon = ICONS[tone];
  return (
    <div className={`${styles.notice} ${styles[tone]}`} role={live ? (tone === 'error' ? 'alert' : 'status') : undefined}>
      <Icon size={16} aria-hidden="true" className={styles.icon} />
      <div className={styles.text}>{children}</div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}
