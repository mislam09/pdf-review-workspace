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
  /** Number of the mark that was saved last, as long as it is the selected one. */
  readonly savedNumber: number | null;
  /** Opens the comment form for that mark; null where its thread is in view anyway. */
  readonly onAddComment: (() => void) | null;
  /** A search ran on a document without any text, which "No results" would not explain. */
  readonly hasNoText: boolean;
  readonly tool: ReviewTool;
  /** A note has been placed and is being written. */
  readonly isComposing: boolean;
  readonly onClose: () => void;
}

/** Decides which one of several possible messages is shown over the page. */
export function PageMessage({ message, savedNumber, onAddComment, hasNoText, tool, isComposing, onClose }: PageMessageProps) {
  if (message?.kind === 'error') {
    return (
      <ViewerMessage tone="error" onClose={onClose}>
        {message.text}
      </ViewerMessage>
    );
  }
  if (message?.kind === 'hint') {
    return (
      <ViewerMessage tone="info" onClose={onClose}>
        {message.text}
      </ViewerMessage>
    );
  }
  if (hasNoText) {
    return (
      <ViewerMessage tone="info">
        This document has no searchable text. Its pages are probably scanned images. Highlight area works on them.
      </ViewerMessage>
    );
  }
  if (message && savedNumber !== null) {
    return (
      <ViewerMessage
        tone="info"
        onClose={onClose}
        action={
          onAddComment && (
            <Button size="small" onClick={onAddComment}>
              Add comment
            </Button>
          )
        }
      >
        Mark {savedNumber} saved on this device.
      </ViewerMessage>
    );
  }
  if (tool === 'select') return null;
  if (tool === 'note' && isComposing) return <ViewerMessage tone="info">Choose another spot to move the note there.</ViewerMessage>;
  return <ToolHint tool={tool} />;
}
