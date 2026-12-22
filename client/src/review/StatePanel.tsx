import type { ReactNode } from 'react';
import { libraryHref } from '../app/routes';
import styles from './StatePanel.module.css';

interface StatePanelProps {
  readonly heading: string;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  /** For when there is no toolbar above, which has the title and the way back otherwise. */
  readonly standalone?: boolean;
}

/** Takes the place of the page when there is none to show, and says why. */
export function StatePanel({ heading, children, actions, standalone = false }: StatePanelProps) {
  const Heading = standalone ? 'h1' : 'h2';
  return (
    <main className={styles.panel}>
      <div className={styles.content} role="alert">
        <Heading>{heading}</Heading>
        <p>{children}</p>
      </div>
      <div className={styles.actions}>
        {actions}
        {standalone && <a href={libraryHref}>Go to your documents</a>}
      </div>
    </main>
  );
}

/** Shown while something is read. It appears late, because usually there is nothing to wait for. */
export function OpeningPanel() {
  return (
    <main className={styles.panel}>
      <p role="status" className={styles.waiting}>
        Opening the document
      </p>
    </main>
  );
}
