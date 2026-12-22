import { ApiError } from '../api/errors';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';

/** Text for a failed request. Says how long to wait when the server asked for a pause. */
export function requestMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429 && error.retryAfterMs !== null) {
    const seconds = Math.max(1, Math.ceil(error.retryAfterMs / 1000));
    const wait = seconds < 120 ? count(seconds, 'second') : count(Math.ceil(seconds / 60), 'minute');
    return `The server received too many attempts. Try again in ${wait}.`;
  }
  return errorMessage(error);
}
