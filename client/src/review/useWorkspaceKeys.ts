import { useEffect, useEffectEvent } from 'react';

interface WorkspaceKeys {
  readonly onFind: () => void;
  readonly onEscape: () => void;
}

/**
 * Shortcuts that work wherever the focus is. Forms, menus and the drawing layer use Escape
 * for themselves first and keep it from getting here.
 */
export function useWorkspaceKeys(keys: WorkspaceKeys): void {
  const find = useEffectEvent(keys.onFind);
  const escape = useEffectEvent(keys.onEscape);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const isFind = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';
      if (isFind) {
        // The browser's own search sees only the page on screen, not the rest of the document.
        event.preventDefault();
        find();
      } else if (event.key === 'Escape') {
        escape();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
