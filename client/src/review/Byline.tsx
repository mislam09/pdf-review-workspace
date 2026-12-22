import type { ReactNode } from 'react';
import { formatDateTime, formatWhen } from '../ui/format';
import styles from './Byline.module.css';
import { useReview } from './reviewContext';

interface BylineProps {
  readonly item: {
    readonly authorName: string;
    readonly isMine: boolean;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly pending: boolean;
    readonly needsAttention: boolean;
  };
  /** Further states of the item. */
  readonly children?: ReactNode;
}

/** Who wrote a mark or reply and when, and whether the server has it already. */
export function Byline({ item, children }: BylineProps) {
  const { mode } = useReview();
  const { authorName, isMine, createdAt, updatedAt, pending, needsAttention } = item;
  const changed = updatedAt === createdAt ? '' : `\nLast changed ${formatDateTime(updatedAt)}`;
  return (
    <p className={styles.byline}>
      <span className={styles.author} dir="auto">
        {authorName}
      </span>
      {/* Without an account the name is "You" already. */}
      {mode === 'shared' && isMine && <span className={styles.author}>(you)</span>}
      <time dateTime={createdAt} title={`${formatDateTime(createdAt)}${changed}`}>
        {formatWhen(createdAt)}
      </time>
      {children}
      {pending && <span className={styles.pending}>Not synchronized yet</span>}
      {needsAttention && <span className={styles.attention}>Your change needs a decision</span>}
    </p>
  );
}
