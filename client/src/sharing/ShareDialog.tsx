import type { DocumentRecord } from '../storage/records';
import { AccessDialog } from './AccessDialog';
import { UploadDialog } from './UploadDialog';

export interface ShareDialogProps {
  readonly document: DocumentRecord;
  readonly onClose: () => void;
  /** Called once an upload of a local document has begun; its progress is shown in the document. */
  readonly onUploadStarted: () => void;
}

/** Sharing means uploading for a local document, and managing access for a shared one. */
export function ShareDialog({ document, onClose, onUploadStarted }: ShareDialogProps) {
  return document.mode === 'local' ? (
    <UploadDialog document={document} onClose={onClose} onStarted={onUploadStarted} />
  ) : (
    <AccessDialog document={document} onClose={onClose} />
  );
}
