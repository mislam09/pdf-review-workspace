import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { errorMessage } from '../ui/errorMessage';
import styles from './StartupProblem.module.css';

/** Shown instead of the application when this browser does not let it store anything. */
export function StartupProblem({ error }: { readonly error: unknown }) {
  return (
    <main className={styles.page}>
      <h1>PDF Review Workspace could not start</h1>
      <Notice tone="error" live actions={<Button onClick={() => location.reload()}>Reload</Button>}>
        {errorMessage(error)}
      </Notice>
    </main>
  );
}
