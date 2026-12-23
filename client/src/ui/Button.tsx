import type { ComponentPropsWithRef, MouseEvent, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import styles from './Button.module.css';

type Variant = 'default' | 'primary' | 'quiet' | 'danger';
type Size = 'default' | 'small';

interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: Variant;
  /** 'small' is for actions that belong to an entry in a list. */
  size?: Size;
  icon?: LucideIcon;
  /** The action is running. The button does nothing then, but unlike a disabled one it keeps the focus. */
  busy?: boolean;
  children: ReactNode;
}

const doNothing = (event: MouseEvent) => event.preventDefault();

export function Button({
  variant = 'default',
  size = 'default',
  icon: Icon,
  children,
  busy = false,
  onClick,
  className,
  type = 'button',
  ...rest
}: ButtonProps) {
  const classes = [styles.button, styles[variant], size === 'small' && styles.small, className];
  return (
    <button
      type={type}
      className={classes.filter(Boolean).join(' ')}
      aria-disabled={busy || undefined}
      onClick={busy ? doNothing : onClick}
      {...rest}
    >
      {Icon && <Icon size={size === 'small' ? 14 : 16} aria-hidden="true" />}
      {children}
    </button>
  );
}

interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children' | 'aria-label'> {
  icon: LucideIcon;
  /** Accessible name; also shown as the tooltip. */
  label: string;
  size?: Size;
  pressed?: boolean;
}

export function IconButton({
  icon: Icon,
  label,
  size = 'default',
  pressed,
  className,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={[styles.icon, size === 'small' && styles.small, className].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      {...rest}
    >
      <Icon size={size === 'small' ? 15 : 18} aria-hidden="true" />
    </button>
  );
}
