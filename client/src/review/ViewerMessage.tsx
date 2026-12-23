import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '../ui/Button';
import styles from './ViewerMessage.module.css';

const PASSING_MS = 8_000;

interface ViewerMessageProps {
  /** An error interrupts what a screen reader is saying. */
  readonly tone?: 'info' | 'error';
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly onClose?: () => void;
  /** Set for news that needs no reaction. Called after a while, unless somebody is using the message. */
  readonly onPassed?: () => void;
}

/** A short message over the lower edge of the page. It lets the pointer through to the page. */
export function ViewerMessage({ tone = 'info', children, action, onClose, onPassed }: ViewerMessageProps) {
  const box = useRef<HTMLDivElement>(null);
  const isPassing = onPassed !== undefined;
  const pass = useEffectEvent(() => onPassed?.());
  useEffect(() => {
    if (!isPassing) return;
    const timer = setInterval(() => {
      if (!box.current?.matches(':hover, :focus-within')) pass();
    }, PASSING_MS);
    return () => clearInterval(timer);
  }, [isPassing]);

  return (
    <div className={styles.position}>
      <div ref={box} className={styles.message} data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
        <p className={styles.text}>{children}</p>
        {action}
        {onClose && <IconButton size="small" icon={X} label="Close message" onClick={onClose} />}
      </div>
    </div>
  );
}
