import { MessageSquarePlus, Pencil, Trash2 } from 'lucide-react';
import { memo, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ANNOTATION_COLORS, type AnnotationColor } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import { reveal } from '../pdf/reveal';
import type { VisibleMark } from '../sync/project';
import { Button, IconButton } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';
import { Menu } from '../ui/Menu';
import { Notice } from '../ui/Notice';
import { Byline } from './Byline';
import { ColorSample } from './ColorSample';
import { DraftForm } from './DraftForm';
import type { FormKind } from './drafts';
import { LongText } from './LongText';
import { NumberChip } from './NumberChip';
import { ReplyItem } from './ReplyItem';
import { useReview } from './reviewContext';
import styles from './Thread.module.css';
import { useForm } from './useForm';

interface ThreadProps {
  readonly mark: VisibleMark;
  readonly isSelected: boolean;
  /** The pointer is on this mark on the page. */
  readonly isHovered: boolean;
  readonly onSelect: (markId: string, pageIndex: number) => void;
  readonly onHover: (markId: string | null) => void;
}

/** One mark with its comment and replies. The actions appear once it is selected. */
export const Thread = memo(function Thread({
  mark,
  isSelected,
  isHovered,
  onSelect,
  onHover,
}: ThreadProps) {
  const { documentId, commands, drafts, announce } = useReview();
  const article = useRef<HTMLElement>(null);
  const goToButton = useRef<HTMLButtonElement>(null);
  const commentForm = useForm('comment', mark.id);
  const replyForm = useForm('reply', mark.id);
  const [isConfirming, setIsConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!isSelected && !isHovered) return;
    // Moving the list away under somebody who is typing would be worse than an unseen thread.
    if (!isSelected && document.activeElement instanceof HTMLTextAreaElement) return;
    return reveal(article.current);
  }, [isSelected, isHovered]);

  /** A press anywhere on the thread leads to its page, except on what is used without looking at the page. */
  const select = (event: MouseEvent<HTMLElement>) => {
    const control = event.target instanceof Element ? event.target.closest('button, form, dialog, [role="menu"]') : null;
    if (control === null || control === goToButton.current) onSelect(mark.id, mark.pageIndex);
  };

  /** After a form closes, the focus goes back to the button that opened it. */
  const focusOpener = (kind: FormKind) => article.current?.querySelector<HTMLElement>(`[data-opens="${kind}"]`)?.focus();

  const run = async (command: () => Promise<void>) => {
    setProblem(null);
    try {
      await command();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  const remove = () =>
    run(async () => {
      setIsConfirming(false);
      await commands.deleteMark(documentId, mark.id, mark.revision);
      drafts.discardFormsOfMark(mark.id);
      announce(`Mark ${mark.number} deleted.`);
    });

  const toggleResolved = () =>
    run(async () => {
      await commands.setResolved(documentId, mark.id, !mark.resolved, mark.revision);
      announce(`Mark ${mark.number} ${mark.resolved ? 'reopened' : 'resolved'}.`);
    });

  const changeColor = (color: AnnotationColor) =>
    run(async () => {
      await commands.updateMark(documentId, mark.id, { color }, mark.revision);
      announce(`Mark ${mark.number} is ${MARK_COLORS[color].label.toLowerCase()} now.`);
    });

  const losesOtherText = mark.replies.length > 0 || (!mark.isMine && mark.body !== '');
  const { permissions } = mark;
  const canDiscuss = permissions.edit || permissions.resolve || permissions.reply;
  const isWriting = commentForm !== null || replyForm !== null;

  return (
    <article
      ref={article}
      className={styles.thread}
      data-thread-id={mark.id}
      data-number={mark.number}
      data-selected={isSelected || undefined}
      data-hovered={isHovered || undefined}
      data-resolved={mark.resolved || undefined}
      aria-label={`Mark ${mark.number}`}
      onClick={select}
      onPointerEnter={() => onHover(mark.id)}
      onPointerLeave={() => onHover(null)}
    >
      <div className={styles.heading}>
        {/* The press reaches the thread, which selects itself. For the keyboard this is its way in. */}
        <button
          ref={goToButton}
          type="button"
          className={styles.goTo}
          aria-label={`Go to mark ${mark.number}`}
          aria-current={isSelected}
        >
          <NumberChip number={mark.number} color={mark.color} kind={mark.kind} resolved={mark.resolved} />
        </button>
        <Byline item={mark}>{mark.resolved && <span className={styles.resolved}>Resolved</span>}</Byline>
        {isSelected && (
          <span className={styles.markActions}>
            {permissions.edit && (
              <Menu
                // At the lower end of the list, the edge of the sidebar would cut the menu off.
                onOpen={(menu) => menu.scrollIntoView({ block: 'nearest' })}
                items={ANNOTATION_COLORS.map((color) => ({
                  id: color,
                  label: MARK_COLORS[color].label,
                  sample: <ColorSample color={color} />,
                  checked: color === mark.color,
                  onSelect: () => void changeColor(color),
                }))}
                trigger={(props) => (
                  <button type="button" className={styles.color} aria-label="Change color" title="Change color" {...props}>
                    <ColorSample color={mark.color} />
                  </button>
                )}
              />
            )}
            {permissions.delete && (
              <IconButton
                size="small"
                icon={Trash2}
                label="Delete mark"
                onClick={() => (losesOtherText ? setIsConfirming(true) : void remove())}
              />
            )}
          </span>
        )}
      </div>

      <div className={styles.content}>
        {mark.quote && (
          <blockquote className={styles.quote} style={{ borderColor: MARK_COLORS[mark.color].fill }} dir="auto">
            {mark.quote}
          </blockquote>
        )}
        {commentForm ? (
          <DraftForm draft={commentForm} currentText={mark.body} onClosed={() => focusOpener('comment')} />
        ) : (
          mark.body && <LongText text={mark.body} />
        )}
        {/* Nothing else would tell what this mark is. */}
        {mark.quote === null && mark.body === '' && !commentForm && <p className={styles.bare}>Area without a comment</p>}

        {mark.replies.length > 0 && (
          <ul className={styles.replies} aria-label="Replies">
            {mark.replies.map((reply) => (
              <ReplyItem key={reply.id} reply={reply} mark={mark} showsActions={isSelected} />
            ))}
          </ul>
        )}
        {replyForm && <DraftForm draft={replyForm} currentText="" onClosed={() => focusOpener('reply')} />}

        {problem && (
          <Notice tone="error" live>
            {problem}
          </Notice>
        )}

        {isSelected && canDiscuss && !isWriting && (
          <div className={styles.actions}>
            {permissions.edit && (
              <Button
                size="small"
                icon={mark.body ? Pencil : MessageSquarePlus}
                data-opens="comment"
                onClick={() => drafts.openComment(mark)}
              >
                {mark.body ? 'Edit comment' : 'Add comment'}
              </Button>
            )}
            {permissions.reply && (
              <Button size="small" data-opens="reply" onClick={() => drafts.openReply(mark)}>
                Reply
              </Button>
            )}
            {permissions.resolve && (
              <Button size="small" onClick={() => void toggleResolved()}>
                {mark.resolved ? 'Reopen' : 'Resolve'}
              </Button>
            )}
          </div>
        )}
      </div>

      {isConfirming && (
        <ConfirmDialog
          title={`Delete mark ${mark.number}`}
          confirmLabel="Delete mark"
          onConfirm={() => void remove()}
          onClose={() => setIsConfirming(false)}
        >
          <p>{describeLoss(mark)}</p>
        </ConfirmDialog>
      )}
    </article>
  );
});

function describeLoss(mark: VisibleMark): string {
  const comment = mark.isMine || mark.body === '' ? null : `the comment by ${mark.authorName}`;
  const replies = mark.replies.length > 0 ? count(mark.replies.length, 'reply', 'replies') : null;
  const lost = [comment, replies].filter((part) => part !== null).join(' and ');
  return `This also deletes ${lost}. It cannot be undone.`;
}
