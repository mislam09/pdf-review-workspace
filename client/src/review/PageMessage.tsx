import type { ReviewTool } from '../pdf/PdfPageView';
import { Button } from '../ui/Button';
import { ToolHint } from './ToolHint';
import { ViewerMessage } from './ViewerMessage';

/** Something to say about the last action on the page. */
export type ActionMessage =
  | { readonly kind: 'error'; readonly text: string }
  | { readonly kind: 'hint'; readonly text: string }
  | { readonly kind: 'saved'; readonly markId: string };

interface PageMessageProps {
  readonly message: ActionMessage | null;
  readonly onClose: () => void;
  /** The message has been on the page long enough. */
  readonly onPassed: () => void;
  /** Number of the mark that was saved last, as long as it is the selected one. */
  readonly savedNumber: number | null;
  /** Opens the comment form for that mark; null where its thread is in view anyway. */
  readonly onAddComment: (() => void) | null;
  /** Brings back text that was discarded; null where there is none or the comments offer it. */
  readonly onRestoreText: (() => void) | null;
  readonly onForgetText: () => void;
  /** A search ran on a document without any text, which "No results" would not explain. */
  readonly hasNoText: boolean;
  /** The chosen tool until it has been used, null afterwards. */
  readonly newTool: ReviewTool | null;
  /** A note has been placed and is being written. */
  readonly isComposing: boolean;
}

/** What there is to say about the page, shown over its lower edge. */
export function PageMessage(props: PageMessageProps) {
  const { message, onClose } = props;
  return (
    <>
      {message?.kind === 'error' && (
        <ViewerMessage tone="error" onClose={onClose}>
          {message.text}
        </ViewerMessage>
      )}
      {/* Always on the page, because screen readers only announce what changes in a region they know. */}
      <div role="status">{message?.kind !== 'error' && <StatusMessage {...props} />}</div>
    </>
  );
}

/** Decides which one of several possible messages is shown. */
function StatusMessage({
  message,
  onClose,
  onPassed,
  savedNumber,
  onAddComment,
  onRestoreText,
  onForgetText,
  hasNoText,
  newTool,
  isComposing,
}: PageMessageProps) {
  if (onRestoreText) {
    return (
      <ViewerMessage onClose={onForgetText} action={<Button size="small" onClick={onRestoreText}>Restore text</Button>}>
        Unsaved text was discarded.
      </ViewerMessage>
    );
  }
  if (message?.kind === 'hint') return <ViewerMessage onClose={onClose}>{message.text}</ViewerMessage>;
  if (hasNoText) {
    return (
      <ViewerMessage>
        This document has no searchable text. Its pages are probably scanned images. Highlight area works on them.
      </ViewerMessage>
    );
  }
  if (savedNumber !== null) {
    return (
      <ViewerMessage
        key={savedNumber}
        onClose={onClose}
        // What offers something to do stays for as long as it takes.
        onPassed={onAddComment ? undefined : onPassed}
        action={onAddComment && <Button size="small" onClick={onAddComment}>Add comment</Button>}
      >
        Mark {savedNumber} saved on this device.
      </ViewerMessage>
    );
  }
  if (newTool === null || newTool === 'select') return null;
  if (newTool === 'note' && isComposing) return <ViewerMessage>Choose another spot to move the note there.</ViewerMessage>;
  return <ToolHint tool={newTool} />;
}
