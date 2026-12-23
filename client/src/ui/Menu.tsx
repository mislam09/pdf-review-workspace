import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Check, type LucideIcon } from 'lucide-react';
import styles from './Menu.module.css';

export interface MenuItem {
  id: string;
  label: string;
  description?: string;
  icon?: LucideIcon;
  /** Drawn in the place of an icon, for example a color sample. */
  sample?: ReactNode;
  /** Set on every item of a menu that chooses one of several values. */
  checked?: boolean;
  danger?: boolean;
  /** It cannot be used now; the description says why. */
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  items: MenuItem[];
  /** Renders the trigger. Spread `props` onto a <button>. */
  trigger: (props: {
    'aria-haspopup': 'menu';
    'aria-expanded': boolean;
    'aria-controls': string | undefined;
    onClick: () => void;
  }) => ReactNode;
  align?: 'start' | 'end';
  /** Called with the menu once it is on the page, for a place where it needs help to be seen. */
  onOpen?: (menu: HTMLElement) => void;
}

/** Button-triggered menu following the ARIA menu button pattern: arrows, Home/End, Escape, outside click. */
export function Menu({ items, trigger, align = 'end', onOpen }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const reportOpen = useEffectEvent(() => menu.current && onOpen?.(menu.current));

  useEffect(() => {
    if (!open) return;
    const items = itemsOf(root.current);
    const usable = items.filter((item) => item.getAttribute('aria-disabled') !== 'true');
    (usable.find((item) => item.getAttribute('aria-checked') === 'true') ?? usable[0] ?? items[0])?.focus();
    reportOpen();
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress);
  }, [open]);

  function closeAndRestoreFocus() {
    setOpen(false);
    root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    const list = itemsOf(root.current);
    const index = list.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => {
      event.preventDefault();
      list[(next + list.length) % list.length]?.focus();
    };
    if (event.key === 'ArrowDown') focusAt(index + 1);
    else if (event.key === 'ArrowUp') focusAt(index - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(list.length - 1);
    else if (event.key === 'Tab') setOpen(false);
    else if (event.key === 'Escape') {
      event.stopPropagation();
      closeAndRestoreFocus();
    }
  }

  return (
    <div ref={root} className={styles.root}>
      {trigger({
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
        onClick: () => setOpen((value) => !value),
      })}
      {open && (
        <div ref={menu} id={id} role="menu" className={`${styles.menu} ${styles[align]}`} onKeyDown={onKeyDown}>
          {items.map(({ id: itemId, label, description, icon: Icon, sample, checked, danger, disabled, onSelect }) => (
            <button
              key={itemId}
              type="button"
              role={checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={checked}
              tabIndex={-1}
              // It can still be reached, because otherwise nobody who uses the keyboard learns the reason.
              aria-disabled={disabled || undefined}
              className={danger ? styles.danger : undefined}
              onClick={() => {
                if (disabled) return;
                closeAndRestoreFocus();
                onSelect();
              }}
            >
              {Icon && <Icon size={16} aria-hidden="true" />}
              {sample}
              <span>
                {label}
                {description && <small>{description}</small>}
              </span>
              {checked && <Check size={16} aria-hidden="true" className={styles.check} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function itemsOf(root: HTMLElement | null): HTMLElement[] {
  return root ? [...root.querySelectorAll<HTMLElement>('[role^="menuitem"]')] : [];
}
