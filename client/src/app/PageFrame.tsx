import type { ReactNode } from 'react';
import { useOnlineUi } from './onlineUi';
import { APPLICATION_NAME } from './pageTitle';
import styles from './PageFrame.module.css';
import { libraryHref } from './routes';

interface PageFrameProps {
  readonly children: ReactNode;
  /** 'narrow' suits a page that is mainly text; 'wide' a list. */
  readonly width?: 'narrow' | 'wide';
}

/** The bar with the application name and the account, around every page except the review itself. */
export function PageFrame({ children, width = 'narrow' }: PageFrameProps) {
  const onlineUi = useOnlineUi();
  return (
    <div className={styles.frame}>
      <header className={styles.bar}>
        <a href={libraryHref} className={styles.name}>
          {APPLICATION_NAME}
        </a>
        {onlineUi && <onlineUi.AccountControl />}
      </header>
      <main className={`${styles.main} ${styles[width]}`}>{children}</main>
    </div>
  );
}
