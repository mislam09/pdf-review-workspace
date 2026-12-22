import { useState } from 'react';
import styles from './LongText.module.css';

const MAX_CHARACTERS = 700;
const MAX_LINES = 12;

const isLong = (text: string) => text.length > MAX_CHARACTERS || text.split('\n', MAX_LINES + 1).length > MAX_LINES;

/** Text somebody wrote, with its line breaks. A very long one starts shortened. */
export function LongText({ text }: { readonly text: string }) {
  const [isExpanded, setIsExpanded] = useState(false);
  if (!isLong(text)) {
    return (
      <p className={styles.text} dir="auto">
        {text}
      </p>
    );
  }
  return (
    <>
      <p className={styles.text} data-shortened={!isExpanded || undefined} dir="auto">
        {text}
      </p>
      <button type="button" className={styles.toggle} aria-expanded={isExpanded} onClick={() => setIsExpanded(!isExpanded)}>
        {isExpanded ? 'Show less' : 'Show all of it'}
      </button>
    </>
  );
}
