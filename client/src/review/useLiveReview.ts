import { liveQuery } from 'dexie';
import { useCallback, useEffect, useState } from 'react';
import type { ProfileStore, ReviewState } from '../storage/profileStore';
import { keepUnchangedMarks } from './sameValue';

export type LiveReview =
  | { readonly status: 'loading' }
  /** The document is not stored on this device, or not any more. */
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly error: unknown }
  | { readonly status: 'ready'; readonly review: ReviewState };

/** Follows the stored review: edits made here, in other tabs and by synchronization all arrive this way. */
export function useLiveReview(store: ProfileStore, documentId: string): { live: LiveReview; retry: () => void } {
  const [live, setLive] = useState<LiveReview>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const subscription = liveQuery(() => store.readReview(documentId)).subscribe({
      next: (review) =>
        setLive((previous) => {
          if (!review) return { status: 'missing' };
          const shown = previous.status === 'ready' ? previous.review.marks : [];
          return { status: 'ready', review: { ...review, marks: keepUnchangedMarks(shown, review.marks) } };
        }),
      error: (error: unknown) => {
        console.error('The review could not be read', error);
        setLive({ status: 'failed', error });
      },
    });
    return () => subscription.unsubscribe();
  }, [store, documentId, attempt]);

  const retry = useCallback(() => {
    setLive({ status: 'loading' });
    setAttempt((count) => count + 1);
  }, []);
  return { live, retry };
}
