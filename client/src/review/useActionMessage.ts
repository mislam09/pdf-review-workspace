import { useEffect, useState } from 'react';

/** Something to say about the last action on the page. */
export type ActionMessage =
  | { readonly kind: 'error'; readonly text: string }
  | { readonly kind: 'hint'; readonly text: string }
  | { readonly kind: 'saved'; readonly markId: string };

const SAVED_MESSAGE_MS = 8_000;

/** Keeps the message until the next one. Only good news goes away by itself. */
export function useActionMessage(): [ActionMessage | null, (message: ActionMessage | null) => void] {
  const [message, setMessage] = useState<ActionMessage | null>(null);
  useEffect(() => {
    if (message?.kind !== 'saved') return;
    const timer = setTimeout(() => setMessage(null), SAVED_MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message]);
  return [message, setMessage];
}
