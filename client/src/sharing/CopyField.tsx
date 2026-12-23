import { useEffect, useId, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '../ui/Button';
import { TextField } from '../ui/Field';
import styles from './CopyField.module.css';

interface CopyFieldProps {
  readonly label: string;
  readonly value: string;
  readonly copyLabel: string;
  readonly hint: string;
}

/**
 * A text to pass on. It takes the focus, because it appears as the answer to an action.
 * If the browser refuses access to the clipboard, the text is selected for copying by hand.
 */
export function CopyField({ label, value, copyLabel, hint }: CopyFieldProps) {
  const root = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [result, setResult] = useState('');

  useEffect(() => root.current?.querySelector('input')?.focus(), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('Copied.');
    } catch {
      // Missing without a secure connection, or refused by a browser setting.
      root.current?.querySelector('input')?.select();
      setResult('The browser did not allow copying. The link is selected; copy it with the keyboard or the context menu.');
    }
  }

  return (
    <div ref={root} className={styles.field}>
      <div className={styles.row}>
        <TextField
          label={label}
          value={value}
          readOnly
          aria-describedby={hintId}
          onFocus={(event) => event.target.select()}
        />
        <Button icon={Copy} variant="primary" onClick={() => void copy()}>
          {copyLabel}
        </Button>
      </div>
      <p id={hintId} className={styles.hint}>
        {hint}
      </p>
      <p role="status">{result}</p>
    </div>
  );
}
