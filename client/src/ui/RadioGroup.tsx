import { useId } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import styles from './RadioGroup.module.css';

export interface RadioOption<Value extends string> {
  value: Value;
  /** What the option shows. */
  content: ReactNode;
  /** Accessible name and tooltip, for options whose content does not say it in full. */
  label?: string;
}

interface RadioGroupProps<Value extends string> {
  label: string;
  options: readonly RadioOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  className?: string;
}

/**
 * A row of choices built on native radio buttons, which bring arrow keys, a single tab stop
 * and the announcements of a radio group. Each input lies invisibly over its option.
 */
export function RadioGroup<Value extends string>({
  label,
  options,
  value,
  onChange,
  onKeyDown,
  className,
}: RadioGroupProps<Value>) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={[styles.group, className].filter(Boolean).join(' ')}
      onKeyDown={onKeyDown}
    >
      {options.map((option) => (
        <label key={option.value} className={styles.option} title={option.label}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            aria-label={option.label}
            onChange={() => onChange(option.value)}
          />
          {option.content}
        </label>
      ))}
    </div>
  );
}
