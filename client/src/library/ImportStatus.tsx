import { useObservable } from '../app/hooks';
import { ProgressBar } from '../app/ProgressBar';
import { Button } from '../ui/Button';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';
import type { Importer } from './importer';
import styles from './ImportStatus.module.css';

/** The file being checked now, and the files that could not be opened, each with its reason. */
export function ImportStatus({ importer }: { readonly importer: Importer }) {
  const { checking, failures } = useObservable(importer, () => importer.state);
  if (!checking && failures.length === 0) return null;
  return (
    <div className={styles.status}>
      {checking && (
        <div className={styles.checking}>
          <p role="status">
            Checking <strong dir="auto">{checking.fileName}</strong>
            {checking.total > 1 && ` (${checking.position} of ${checking.total})`}
          </p>
          <ProgressBar label={`Checking ${checking.fileName}`} />
          <Button variant="quiet" onClick={() => importer.cancel()}>
            Cancel
          </Button>
        </div>
      )}
      {failures.length > 0 && (
        <Notice tone="error" live actions={<Button onClick={() => importer.dismissFailures()}>Dismiss</Button>}>
          <p>{failures.length === 1 ? 'This file was not added:' : `${count(failures.length, 'file')} were not added:`}</p>
          <ul className={styles.failures}>
            {failures.map(({ id, fileName, message }) => (
              <li key={id}>
                <strong dir="auto">{fileName}</strong> {message}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}
