import { useState } from 'react';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';

/** Shown once after an upload, because the document then is shared with nobody yet. */
export function PublishedNotice({ onInvite }: { readonly onInvite: () => void }) {
  const [isDismissed, setIsDismissed] = useState(false);
  if (isDismissed) return null;
  return (
    <Notice
      tone="info"
      live
      actions={
        <>
          <Button onClick={() => setIsDismissed(true)}>Dismiss</Button>
          <Button
            variant="primary"
            onClick={() => {
              setIsDismissed(true);
              onInvite();
            }}
          >
            Invite people
          </Button>
        </>
      }
    >
      The upload is complete. Only you can open this document on {location.host} until you invite somebody.
    </Notice>
  );
}
