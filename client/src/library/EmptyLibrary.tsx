import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import styles from './EmptyLibrary.module.css';

const QUICKSTART_URL = `${import.meta.env.BASE_URL}quickstart.pdf`;

async function fetchQuickstart(): Promise<File> {
  const response = await fetch(QUICKSTART_URL);
  if (!response.ok) throw new Error(`The quickstart guide was answered with status ${response.status}`);
  return new File([await response.blob()], 'Quickstart guide.pdf', { type: 'application/pdf' });
}

export function EmptyLibrary({ onOpenFile }: { readonly onOpenFile: (files: readonly File[]) => Promise<void> }) {
  const [isLoading, setIsLoading] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  async function openQuickstart() {
    setIsLoading(true);
    setHasFailed(false);
    try {
      await onOpenFile([await fetchQuickstart()]);
    } catch (error) {
      console.error('The quickstart guide could not be loaded', error);
      setHasFailed(true);
    }
    setIsLoading(false);
  }

  return (
    <div className={styles.empty}>
      <p>
        No local documents yet. Choose “Open PDF” to read a file, mark text and areas, and write notes. The original file
        is never changed.
      </p>
      <p>
        <Button icon={BookOpen} onClick={() => void openQuickstart()} disabled={isLoading}>
          Open the quickstart guide
        </Button>
      </p>
      <p className={styles.hint}>A PDF of three pages that explains the tools. You can try them on it.</p>
      {hasFailed && (
        <Notice tone="error" live>
          The guide could not be loaded. Check your connection and try again.
        </Notice>
      )}
    </div>
  );
}
