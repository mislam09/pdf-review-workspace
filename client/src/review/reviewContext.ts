import { createContext, use } from 'react';
import type { DocumentRecord } from '../storage/records';
import type { ReviewCommands } from '../storage/reviewCommands';
import type { Announce } from './Announcer';
import type { ReviewDrafts } from './drafts';

/** What the parts of an open review need to act on it. None of it changes while marks are edited. */
export interface ReviewContextValue {
  readonly documentId: string;
  readonly mode: DocumentRecord['mode'];
  readonly commands: ReviewCommands;
  readonly drafts: ReviewDrafts;
  readonly announce: Announce;
}

export const ReviewContext = createContext<ReviewContextValue | null>(null);

export function useReview(): ReviewContextValue {
  const review = use(ReviewContext);
  if (!review) throw new Error('useReview needs a ReviewContext above it');
  return review;
}
