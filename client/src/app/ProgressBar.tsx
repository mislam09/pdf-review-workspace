import styles from './ProgressBar.module.css';

interface ProgressBarProps {
  readonly label: string;
  /** Leave both out while the amount of work is unknown. */
  readonly value?: number | null;
  readonly max?: number | null;
}

export function ProgressBar({ label, value, max }: ProgressBarProps) {
  // A maximum of zero is not valid; it means that there is nothing to count.
  const isKnown = value != null && max != null && max > 0;
  return <progress className={styles.bar} aria-label={label} value={isKnown ? value : undefined} max={isKnown ? max : undefined} />;
}
