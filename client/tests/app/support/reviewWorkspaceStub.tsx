import { useLiveQuery } from 'dexie-react-hooks';
import type { ReviewWorkspaceProps } from '../../../src/review/ReviewWorkspace';

/** Stands in for the review page, which has its own tests: only what the shell gives it matters here. */
export function ReviewWorkspace({ store, documentId, onShare, onSignIn, notices }: ReviewWorkspaceProps) {
  const review = useLiveQuery(() => store.readReview(documentId), [store, documentId]);
  return (
    <main data-testid="review" data-document-id={documentId}>
      <h1>{review?.document.title}</h1>
      {notices}
      <p>{review && `${review.marks.length} marks`}</p>
      {onShare && <button onClick={onShare}>Share</button>}
      {onSignIn && <button onClick={onSignIn}>Sign in from the review</button>}
    </main>
  );
}
