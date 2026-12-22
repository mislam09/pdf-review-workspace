import type { ReactNode } from 'react';
import { libraryHref } from './routes';
import styles from './StandaloneLink.module.css';

interface StandaloneLinkProps {
  readonly href: string;
  readonly children: ReactNode;
  /** Opens beside the application, which keeps its state. */
  readonly newTab?: boolean;
}

/** A link in a line of its own, large enough to touch. */
export function StandaloneLink({ href, children, newTab = false }: StandaloneLinkProps) {
  return (
    <p>
      <a href={href} className={styles.link} target={newTab ? '_blank' : undefined} rel={newTab ? 'noreferrer' : undefined}>
        {children}
      </a>
    </p>
  );
}

/** The way out of every page that cannot show what was asked for. */
export function LibraryLink() {
  return <StandaloneLink href={libraryHref}>Go to your documents</StandaloneLink>;
}
