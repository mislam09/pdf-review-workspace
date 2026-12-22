import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import styles from './Popover.module.css';

/** Smallest distance between the panel and the edge of the window. */
const EDGE = 8;

interface PopoverProps {
  /** Renders the trigger. Spread `props` onto a <button>. */
  trigger: (props: { 'aria-expanded': boolean; 'aria-controls': string; onClick: () => void }) => ReactNode;
  /** Content of the panel; call `close` after an action that settles the matter. */
  children: (close: () => void) => ReactNode;
  align?: 'start' | 'end';
  side?: 'below' | 'above';
}

/**
 * A panel that a button shows and hides, for details and controls that need no dialog. The
 * rest of the page stays usable. Escape and a press elsewhere close it.
 */
export function Popover({ trigger, children, align = 'end', side = 'below' }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  // On a phone, a panel that starts at its trigger can be wider than the room beside it.
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const { left, right } = panel.current.getBoundingClientRect();
    const shift = Math.min(0, document.documentElement.clientWidth - EDGE - right) || Math.max(0, EDGE - left);
    if (shift !== 0) panel.current.style.translate = `${shift}px`;
  }, [open]);

  useEffect(() => {
    const element = root.current;
    if (!open || !element) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!element.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress);
      // The focus is lost if it was in the panel. The trigger is where it came from.
      if (document.activeElement === document.body) element.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    };
  }, [open]);

  const close = () => setOpen(false);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    close();
  };

  return (
    <div ref={root} className={styles.root} onKeyDown={onKeyDown}>
      {trigger({ 'aria-expanded': open, 'aria-controls': id, onClick: () => setOpen((value) => !value) })}
      {open && (
        <div ref={panel} id={id} className={`${styles.panel} ${styles[align]} ${styles[side]}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
