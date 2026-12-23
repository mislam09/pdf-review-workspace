import { useEffect, useState, type ReactNode } from 'react';

const DELAY_MS = 400;

/** Shows its content only if it is still called for after a moment, for a state that is often only passed through. */
export function Late({ children }: { readonly children: ReactNode }) {
  const [isDue, setIsDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsDue(true), DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return isDue ? children : null;
}
