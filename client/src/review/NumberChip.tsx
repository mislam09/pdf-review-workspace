import type { AnnotationColor, AnnotationKind } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import styles from './NumberChip.module.css';

interface NumberChipProps {
  readonly number: number;
  readonly color: AnnotationColor;
  readonly kind: AnnotationKind;
  readonly resolved?: boolean;
}

/** A mark's number as it looks on the page: a round pin for a note, a tag for the others. */
export function NumberChip({ number, color, kind, resolved = false }: NumberChipProps) {
  const { fill, edge } = MARK_COLORS[color];
  return (
    <span className={styles.chip} data-kind={kind} style={{ background: resolved ? '#ffffff' : fill, borderColor: edge }}>
      {number}
    </span>
  );
}
