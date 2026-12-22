import type { ReactNode } from 'react';
import type { AnnotationColor } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import styles from './ColorSample.module.css';

/** A spot of a mark color. The color is always named next to it or in its control's label. */
export function ColorSample({ color, children }: { readonly color: AnnotationColor; readonly children?: ReactNode }) {
  const { fill, edge } = MARK_COLORS[color];
  return (
    <span className={styles.sample} style={{ background: fill, borderColor: edge }}>
      {children}
    </span>
  );
}
