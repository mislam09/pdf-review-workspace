import { ArrowLeft, ChevronDown, Download, FileDown, FileText, UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { libraryHref } from '../app/routes';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import styles from './TopBar.module.css';

interface TopBarProps {
  readonly title: string;
  readonly status: ReactNode;
  readonly onShare: (() => void) | null;
  readonly onDownloadOriginal: () => void;
  readonly onExport: () => void;
}

export function TopBar({ title, status, onShare, onDownloadOriginal, onExport }: TopBarProps) {
  return (
    <header className={styles.bar}>
      <a href={libraryHref} className={styles.library}>
        <ArrowLeft size={16} aria-hidden="true" />
        <span className={styles.label}>Library</span>
      </a>
      <h1 className={styles.title} title={title} dir="auto">
        {title}
      </h1>
      {status}
      {onShare && (
        <Button icon={UserPlus} onClick={onShare} className={styles.action} title="Share">
          <span className={styles.label}>Share</span>
        </Button>
      )}
      <Menu
        items={[
          {
            id: 'original',
            label: 'Download original',
            description: 'The file as it was opened, without marks',
            icon: FileText,
            onSelect: onDownloadOriginal,
          },
          {
            id: 'export',
            label: 'Export review',
            description: 'A copy with the marks drawn in, or with a list of all comments',
            icon: FileDown,
            onSelect: onExport,
          },
        ]}
        trigger={(props) => (
          <Button icon={Download} className={styles.action} title="Download" {...props}>
            <span className={styles.label}>Download</span>
            <ChevronDown size={14} aria-hidden="true" className={styles.chevron} />
          </Button>
        )}
      />
    </header>
  );
}
