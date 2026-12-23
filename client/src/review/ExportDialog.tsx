import { useEffect, useId, useState } from 'react';
import { Download } from 'lucide-react';
import type { ProfileStore } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { errorMessage } from '../ui/errorMessage';
import { count } from '../ui/format';
import { Notice } from '../ui/Notice';
import { draftsOf, useDrafts } from './drafts';
import styles from './ExportDialog.module.css';
import { declaresSignature, exportReview, type ExportFormat } from './exportActions';
import { useLiveReview } from './useLiveReview';

const FORMATS: { readonly value: ExportFormat; readonly label: string; readonly description: string }[] = [
  {
    value: 'pdf',
    label: 'Annotated PDF',
    description:
      'A copy of the document with the highlights, areas and numbered notes drawn into its pages. Other programs show them but cannot edit them as annotations. The comments are not in it.',
  },
  {
    value: 'bundle',
    label: 'Review bundle (ZIP)',
    description:
      'The annotated PDF and comments.txt, a list of all comments and replies. The numbers in the list are the ones on the pages.',
  },
];

interface ExportDialogProps {
  readonly store: ProfileStore;
  readonly documentId: string;
  readonly onClose: () => void;
}

export function ExportDialog({ store, documentId, onClose }: ExportDialogProps) {
  const { live } = useLiveReview(store, documentId);
  const review = live.status === 'ready' ? live.review : null;
  const hasUnsavedText = useDrafts(draftsOf(store, documentId), (drafts) => drafts.hasUnsavedText);
  const id = useId();
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [isSigned, setIsSigned] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    declaresSignature(store, documentId).then(
      (signed) => isCurrent && setIsSigned(signed),
      (error: unknown) => isCurrent && setProblem(errorMessage(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [store, documentId]);

  async function submit() {
    if (!review) return;
    setIsExporting(true);
    setProblem(null);
    try {
      await exportReview(store, review, format);
      onClose();
    } catch (error) {
      console.error('The export failed', error);
      setProblem(errorMessage(error));
      setIsExporting(false);
    }
  }

  const unreadable =
    live.status === 'failed'
      ? errorMessage(live.error)
      : live.status === 'missing'
        ? 'This document is not on this device any more.'
        : null;
  const unsent = review?.counts.unsent ?? 0;
  const undecided = review?.attention.length ?? 0;

  return (
    <Dialog
      title="Export review"
      width="medium"
      busy={isExporting}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={onClose} disabled={isExporting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={Download} busy={isExporting} disabled={!review}>
            {isExporting ? 'Exporting' : 'Export'}
          </Button>
        </>
      }
    >
      <fieldset className={styles.formats}>
        <legend className="visually-hidden">Format</legend>
        {FORMATS.map(({ value, label, description }) => (
          <label key={value} className={styles.format}>
            <input
              type="radio"
              name="format"
              value={value}
              checked={format === value}
              aria-labelledby={`${id}-${value}`}
              aria-describedby={`${id}-${value}-description`}
              onChange={() => setFormat(value)}
            />
            <span>
              <strong id={`${id}-${value}`}>{label}</strong>
              <small id={`${id}-${value}-description`}>{description}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {review?.marks.length === 0 && (
        <Notice tone="info">There are no marks in this document, so the exported pages look like the original.</Notice>
      )}
      {unsent > 0 && (
        <Notice tone="info">
          The export includes {count(unsent, 'change')} made on this device that the server has not received yet.
        </Notice>
      )}
      {undecided > 0 && (
        <Notice tone="warning">
          {count(undecided, 'change')} listed under “Changes need attention” {undecided === 1 ? 'is' : 'are'} not
          included.
        </Notice>
      )}
      {hasUnsavedText && (
        <Notice tone="warning">You have written text that is not saved yet. It is not included.</Notice>
      )}
      {isSigned && (
        <Notice tone="warning">
          This document contains a digital signature. The signature will not be valid in the exported copy. The original
          stays unchanged.
        </Notice>
      )}
      {(problem ?? unreadable) && (
        <Notice tone="error" live>
          {problem ?? unreadable}
        </Notice>
      )}
    </Dialog>
  );
}
