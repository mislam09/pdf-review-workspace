import { useEffect } from 'react';

/**
 * Browsers open a file that is dropped on a page which does not expect it, in place of the
 * page and of everything being typed there. Only the library accepts files; it handles the
 * events before this does.
 */
export function useIgnoredFileDrops(): void {
  useEffect(() => {
    const ignore = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', ignore);
    window.addEventListener('drop', ignore);
    return () => {
      window.removeEventListener('dragover', ignore);
      window.removeEventListener('drop', ignore);
    };
  }, []);
}
