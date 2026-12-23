import { Download, Ellipsis, FileOutput, Pencil, RefreshCw, Trash2, TriangleAlert, Users, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useIsOnline, usePublishProgress, useSession, useSyncStatus } from '../app/hooks';
import { documentHref } from '../app/routes';
import type { LibraryEntry } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { IconButton } from '../ui/Button';
import { count, formatBytes, formatDateTime, formatWhen } from '../ui/format';
import { Menu, type MenuItem } from '../ui/Menu';
import { offeredActions, type DocumentAction } from './documentActions';
import { describeThreads, documentCondition, latestActivity, ROLE_LABELS, type DocumentCondition } from './documentFacts';
import styles from './DocumentRow.module.css';

const ACTIONS: Record<DocumentAction, { readonly label: string; readonly icon: LucideIcon; readonly danger?: boolean }> = {
  rename: { label: 'Rename', icon: Pencil },
  download: { label: 'Download original', icon: Download },
  export: { label: 'Export review', icon: FileOutput },
  share: { label: 'Share', icon: Users },
  remove: { label: 'Remove from this device', icon: X },
  delete: { label: 'Delete for everyone', icon: Trash2, danger: true },
};

interface DocumentRowProps {
  readonly entry: LibraryEntry;
  readonly onAction: (action: DocumentAction, document: DocumentRecord) => void;
}

export function DocumentRow({ entry, onAction }: DocumentRowProps) {
  const { document, openThreads, resolvedThreads, counts } = entry;
  const { id, mode, title, originalName, pageCount, sizeBytes, hasLocalCopy } = document;
  const status = useSyncStatus(document, counts);
  const session = useSession();
  const online = useIsOnline();
  const isUploading = usePublishProgress(id) !== null;
  const condition = documentCondition(document, status, isUploading);
  const activity = latestActivity(document);
  const items = offeredActions(document, session && { session: session.status, online }).map(
    ({ action, unavailable }): MenuItem => ({
      id: action,
      ...ACTIONS[action],
      description: unavailable ?? undefined,
      disabled: unavailable !== null,
      onSelect: () => onAction(action, document),
    }),
  );

  return (
    <li className={styles.row} data-document-id={id} data-mode={mode}>
      <div className={styles.name}>
        <a href={documentHref(id)} className={styles.title} dir="auto">
          {title}
        </a>
        <Origin document={document} showFileName={!isNamedAfterFile(title, originalName)} />
        {condition && <Condition condition={condition} />}
      </div>
      <div className={styles.details}>
        <div className={styles.facts}>
          <span>{count(pageCount, 'page')}</span>
          <small>{formatBytes(sizeBytes)}</small>
        </div>
        <div className={styles.facts}>
          <span>{describeThreads(openThreads, resolvedThreads)}</span>
          <small>{hasLocalCopy ? 'Available offline' : 'Not on this device'}</small>
        </div>
        <div className={`${styles.facts} ${styles.activity}`}>
          <time dateTime={activity.at} title={formatDateTime(activity.at)}>
            {formatWhen(activity.at)}
          </time>
          <small>{activity.label}</small>
        </div>
      </div>
      <div className={styles.actions}>
        <Menu
          items={items}
          onOpen={showWhole}
          trigger={(props) => <IconButton icon={Ellipsis} label={`Actions for ${title}`} {...props} />}
        />
      </div>
    </li>
  );
}

/** The menu of a row near the lower edge of the window continues below it. */
function showWhole(menu: HTMLElement): void {
  const hidden = menu.getBoundingClientRect().bottom + 8 - window.innerHeight;
  if (hidden > 0) window.scrollBy({ top: hidden });
}

const isNamedAfterFile = (title: string, originalName: string): boolean =>
  originalName === title || originalName.replace(/\.pdf$/i, '') === title;

/** Where the document comes from: the file it was made from, and for a shared one its owner. */
function Origin({ document, showFileName }: { readonly document: DocumentRecord; readonly showFileName: boolean }) {
  const { mode, originalName, ownerName, role } = document;
  const isShared = mode === 'shared';
  if (!showFileName && !isShared) return null;
  return (
    <p className={styles.origin}>
      {showFileName && <span dir="auto">{originalName}</span>}
      {isShared && role === 'owner' && <span>Owned by you</span>}
      {isShared && role !== 'owner' && (
        <>
          <span>
            Owned by <bdi>{ownerName}</bdi>
          </span>
          <span>{ROLE_LABELS[role]}</span>
        </>
      )}
    </p>
  );
}

function Condition({ condition: { tone, text } }: { readonly condition: DocumentCondition }) {
  const Icon = tone === 'attention' ? TriangleAlert : RefreshCw;
  return (
    <p className={`${styles.condition} ${styles[tone]}`}>
      <Icon size={14} aria-hidden="true" />
      {text}
    </p>
  );
}
