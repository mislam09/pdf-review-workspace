import { useState } from 'react';
import { RemoveDialog } from '../library/RemoveDialog';
import type { ProfileStore } from '../storage/profileStore';
import type { DocumentRecord } from '../storage/records';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { libraryHref, navigate } from './routes';

/** Explains what is left after the owner removed this person or deleted the document. */
export function RevokedNotice({ store, document }: { readonly store: ProfileStore; readonly document: DocumentRecord }) {
  const [isRemoving, setIsRemoving] = useState(false);
  return (
    <>
      <Notice tone="warning" live actions={<Button onClick={() => setIsRemoving(true)}>Remove from this device</Button>}>
        The server no longer offers this document to your account. The owner removed your access or deleted it. This copy
        stays on this device until you remove it; you can still read and export it.
      </Notice>
      {isRemoving && (
        <RemoveDialog
          store={store}
          document={document}
          onClose={() => setIsRemoving(false)}
          onRemoved={() => navigate(libraryHref)}
        />
      )}
    </>
  );
}
