import { MessageSquareText, Pencil } from 'lucide-react';
import type { Ref } from 'react';
import { Button } from '../ui/Button';
import styles from './CommentsButton.module.css';
import { useDrafts } from './drafts';
import { useReview } from './reviewContext';

interface CommentsButtonProps {
  readonly count: number;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly ref: Ref<HTMLButtonElement>;
}

/** Opens the comments on a narrow screen, and shows when text is waiting in them. */
export function CommentsButton({ count, isOpen, onToggle, ref }: CommentsButtonProps) {
  const { drafts } = useReview();
  const isWriting = useDrafts(drafts, ({ hasUnsavedText }) => hasUnsavedText);
  return (
    <Button
      ref={ref}
      className={styles.button}
      aria-label={`Comments, ${count}${isWriting ? ', unsaved text' : ''}`}
      aria-expanded={isOpen}
      onClick={onToggle}
    >
      <span className={styles.count}>
        {isWriting ? <Pencil size={16} aria-hidden="true" /> : <MessageSquareText size={16} aria-hidden="true" />}
        {count}
      </span>
      <span className={styles.caption}>{isWriting ? 'Unsaved' : 'Comments'}</span>
    </Button>
  );
}
