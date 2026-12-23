import { Pencil, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { VisibleMark, VisibleReply } from '../sync/project';
import { IconButton } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { errorMessage } from '../ui/errorMessage';
import { Notice } from '../ui/Notice';
import { Byline } from './Byline';
import { DraftForm } from './DraftForm';
import { LongText } from './LongText';
import { useReview } from './reviewContext';
import styles from './ReplyItem.module.css';
import { useForm } from './useForm';

interface ReplyItemProps {
  readonly reply: VisibleReply;
  readonly mark: VisibleMark;
  readonly showsActions: boolean;
}

export function ReplyItem({ reply, mark, showsActions }: ReplyItemProps) {
  const { documentId, commands, drafts, announce } = useReview();
  const item = useRef<HTMLLIElement>(null);
  const form = useForm('reply-edit', reply.id);
  const [isConfirming, setIsConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const remove = async () => {
    setIsConfirming(false);
    setProblem(null);
    // This entry disappears, possibly before the command returns, and the focus would go with it.
    const thread = item.current?.closest('article');
    try {
      await commands.deleteReply(documentId, reply.id, reply.revision);
      announce('Reply deleted.');
      thread?.querySelector<HTMLElement>('[data-opens="reply"]')?.focus();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  return (
    <li ref={item} className={styles.reply}>
      <div className={styles.heading}>
        <Byline item={reply} />
        {showsActions && !form && (
          <span className={styles.actions}>
            {reply.permissions.edit && (
              <IconButton
                size="small"
                icon={Pencil}
                label="Edit reply"
                data-opens="reply-edit"
                onClick={() => drafts.openReplyEdit(mark, reply)}
              />
            )}
            {reply.permissions.delete && (
              <IconButton
                size="small"
                icon={Trash2}
                label="Delete reply"
                onClick={() => (reply.isMine ? void remove() : setIsConfirming(true))}
              />
            )}
          </span>
        )}
      </div>
      {form ? (
        <DraftForm
          draft={form}
          currentText={reply.body}
          onClosed={() => item.current?.querySelector<HTMLElement>('[data-opens="reply-edit"]')?.focus()}
        />
      ) : (
        <LongText text={reply.body} />
      )}
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
      {isConfirming && (
        <ConfirmDialog
          title="Delete reply"
          confirmLabel="Delete reply"
          onConfirm={() => void remove()}
          onClose={() => setIsConfirming(false)}
        >
          <p>This deletes the reply by {reply.authorName}. It cannot be undone.</p>
        </ConfirmDialog>
      )}
    </li>
  );
}
