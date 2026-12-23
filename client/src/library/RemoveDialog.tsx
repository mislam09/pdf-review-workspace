import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { ProfileStore, ReviewState } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';

interface RemoveDialogProps {
  readonly store: ProfileStore;
  readonly document: DocumentRecord;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
}

/** Removes a document from this device only, after saying what exists nowhere else. */
export function RemoveDialog({ store, document, onClose, onRemoved }: RemoveDialogProps) {
  // Live, because changes can still arrive or be sent while the question is on the screen.
  const review = useLiveQuery(() => store.readReview(document.id), [store, document.id]);
  const [problem, setProblem] = useState<string | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  // Nothing to ask about until the numbers are known.
  if (!review) return null;
  const unsynchronized = review.counts.unsent + review.counts.refused;

  async function remove() {
    setIsRemoving(true);
    setProblem(null);
    try {
      // Only what the dialog has announced may be lost.
      const result = await store.removeLocalCopy(document.id, { discardUnsynchronized: unsynchronized > 0 });
      if (result.removed) return onRemoved();
      setProblem('This document was changed a moment ago. Read the numbers again before you remove it.');
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setIsRemoving(false);
  }

  return (
    <Dialog
      title="Remove from this device"
      onClose={onClose}
      busy={isRemoving}
      isQuestion
      footer={
        <>
          <Button onClick={onClose} disabled={isRemoving}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void remove()} busy={isRemoving}>
            {unsynchronized > 0 ? 'Discard changes and remove' : 'Remove from this device'}
          </Button>
        </>
      }
    >
      <p>
        <strong dir="auto">{document.title}</strong>
      </p>
      <Consequences review={review} />
      {unsynchronized > 0 && (
        <Notice tone="warning">
          {count(unsynchronized, 'change')} made on this device {unsynchronized === 1 ? 'has' : 'have'} not reached the
          server and will be lost.
        </Notice>
      )}
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
    </Dialog>
  );
}

function Consequences({ review: { document, marks } }: { readonly review: ReviewState }) {
  if (document.mode === 'shared' && document.access === 'active') {
    return (
      <p>
        The PDF and its marks are removed from this browser. The document stays on the server for you and everyone else,
        and you can download it again.
      </p>
    );
  }
  const replies = marks.reduce((sum, mark) => sum + mark.replies.length, 0);
  const contents = [
    'the PDF',
    ...(marks.length > 0 ? [count(marks.length, 'mark')] : []),
    ...(replies > 0 ? [count(replies, 'reply', 'replies')] : []),
  ];
  const list = new Intl.ListFormat('en').format(contents);
  if (document.mode === 'shared') {
    return (
      <p>
        This deletes {list} from this browser. Your account has no access to the document any more, so you cannot
        download it again.
      </p>
    );
  }
  return (
    <p>
      This permanently deletes {list}. The application keeps no other copy, so this cannot be undone. The PDF file you
      opened is not touched.
    </p>
  );
}
