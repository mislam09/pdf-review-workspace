import { useCallback, useEffect, useState } from 'react';
import { openPdf, type PdfHandle } from '../pdf/engine';
import type { ProfileStore } from '../storage/profileStore';

export type OpeningPdf =
  | { readonly status: 'opening' }
  | { readonly status: 'open'; readonly pdf: PdfHandle }
  | { readonly status: 'failed'; readonly error: unknown };

/** Opens the stored file and closes it again when the document is left. */
export function useOpenPdf(store: ProfileStore, documentId: string): { opening: OpeningPdf; retry: () => void } {
  const [opening, setOpening] = useState<OpeningPdf>({ status: 'opening' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    const opened = store.readFileBytes(documentId).then(openPdf);
    opened.then(
      (pdf) => isCurrent && setOpening({ status: 'open', pdf }),
      (error: unknown) => {
        if (!isCurrent) return;
        console.error('The document could not be opened', error);
        setOpening({ status: 'failed', error });
      },
    );
    return () => {
      isCurrent = false;
      // This runs before the page view below has stopped drawing, so closing waits for that.
      // A document that failed to open has nothing to close, and its error was reported above.
      void opened.then((pdf) => pdf.destroy()).catch(() => undefined);
    };
  }, [store, documentId, attempt]);

  const retry = useCallback(() => {
    setOpening({ status: 'opening' });
    setAttempt((count) => count + 1);
  }, []);
  return { opening, retry };
}
