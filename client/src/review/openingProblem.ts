import { StorageError } from '../storage/errors';
import { errorMessage } from '../ui/errorMessage';

const REST_IS_SAFE = 'The file and its marks are still on this device. Download saves the file.';

/** Says why the pages cannot be shown, and what is still there. */
export function describeOpeningProblem(error: unknown): string {
  if (error instanceof StorageError) {
    if (error.code !== 'not_found') return error.message;
    return 'The file is missing in the storage of this browser. The marks and comments are still there.';
  }
  // Compared by name, because the class comes from PDF.js, which this module does not need otherwise.
  if (error instanceof Error && error.name === 'InvalidPDFException') {
    return `The stored file is damaged or incomplete. ${REST_IS_SAFE}`;
  }
  return `${errorMessage(error)} ${REST_IS_SAFE}`;
}
