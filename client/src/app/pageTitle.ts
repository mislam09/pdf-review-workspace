import { useEffect } from 'react';

export const APPLICATION_NAME = 'PDF Review Workspace';

/** Names the browser tab after what it shows. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} - ${APPLICATION_NAME}`;
  }, [title]);
}
