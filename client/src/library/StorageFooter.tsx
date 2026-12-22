import { useOfflineSupport } from '../app/offlineSupport';
import { useServices } from '../app/services';
import { StandaloneLink } from '../app/StandaloneLink';
import { formatBytes } from '../ui/format';
import { useStorageFacts } from './storageFacts';
import styles from './StorageFooter.module.css';

const HOSTING_GUIDE = 'https://github.com/mislam09/pdf-review-workspace/blob/main/docs/deployment.md';

/** Facts about storage as reported by the browser. They are read again when `documents` changes. */
export function StorageFooter({ documents }: { readonly documents: unknown }) {
  const { online } = useServices();
  const { worksOffline } = useOfflineSupport();
  const facts = useStorageFacts(documents, worksOffline);
  return (
    <footer className={styles.footer}>
      {facts && (
        <p>
          {facts.usedBytes !== null &&
            `Documents and the application use ${formatBytes(facts.usedBytes)} of this browser's storage. `}
          {facts.isPersistent
            ? 'The browser keeps them until you delete them or clear its data.'
            : 'The browser may clear them when disk space runs low, so keep your original files and export important reviews.'}
        </p>
      )}
      {worksOffline && <p>The application is ready to work offline.</p>}
      {!online && (
        <p>
          This edition works on one device. To review with other people,{' '}
          <a href={HOSTING_GUIDE} target="_blank" rel="noreferrer">
            host the application yourself
          </a>
          .
        </p>
      )}
      <StandaloneLink href={`${import.meta.env.BASE_URL}third-party-notices.txt`} newTab>
        Third-party notices
      </StandaloneLink>
    </footer>
  );
}
