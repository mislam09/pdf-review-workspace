import type { ReviewTool } from '../pdf/PdfPageView';
import styles from './ToolHint.module.css';
import { ViewerMessage } from './ViewerMessage';

interface Hint {
  readonly pointer: string;
  readonly touch: string;
  /** How to do the same with the keyboard, after Enter has moved it from the tool to the page. */
  readonly keyboard: string | null;
}

const HINTS: Record<Exclude<ReviewTool, 'select'>, Hint> = {
  highlight: {
    pointer: 'Drag across text to highlight it.',
    touch: 'Press and hold to select text, then tap Highlight selection.',
    keyboard: null,
  },
  area: {
    pointer: 'Drag across the page to mark an area.',
    touch: 'Drag across the page to mark an area.',
    keyboard: 'Keyboard: Enter, arrow keys to move, Enter at two opposite corners.',
  },
  note: {
    pointer: 'Click where the note belongs.',
    touch: 'Tap where the note belongs.',
    keyboard: 'Keyboard: Enter, arrow keys to move, Enter to place it.',
  },
};

/** Says how the chosen tool is used, by pointer, by touch or with the keyboard. */
export function ToolHint({ tool }: { readonly tool: Exclude<ReviewTool, 'select'> }) {
  const { pointer, touch, keyboard } = HINTS[tool];
  return (
    <ViewerMessage tone="info">
      <span className={styles.pointer}>
        {pointer} {keyboard && <span className={styles.keyboard}>{keyboard} </span>}
        <span className={styles.keyboard}>Escape returns to Select.</span>
      </span>
      <span className={styles.touch}>{touch}</span>
    </ViewerMessage>
  );
}
