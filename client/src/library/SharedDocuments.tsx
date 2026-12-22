import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAccountActions } from '../app/accountActions';
import { useIsOnline, useObservable, useSession } from '../app/hooks';
import type { OnlineServices } from '../auth/onlineServices';
import type { AccountContext } from '../storage/profileStore';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { DocumentSection } from './DocumentSection';
import styles from './SharedDocuments.module.css';

interface SharedDocumentsProps {
  readonly account: AccountContext | null;
  readonly online: OnlineServices;
}

/** Documents of the account in use, or one line about what would be here with an account. */
export function SharedDocuments({ account, online }: SharedDocumentsProps) {
  if (account) return <AccountDocuments account={account} online={online} />;
  return (
    <section className={styles.placeholder} aria-labelledby="shared-heading">
      <h2 id="shared-heading">Shared documents</h2>
      <p>After you sign in, documents that you share or that others share with you are listed here.</p>
    </section>
  );
}

function AccountDocuments({ account, online }: { readonly account: AccountContext; readonly online: OnlineServices }) {
  const { store } = account;
  const entries = useLiveQuery(() => store.listDocuments(), [store]);
  const isListCurrent = useRefreshedList(online, account);
  if (!entries) return null;
  return (
    <DocumentSection
      heading="Shared documents"
      store={store}
      entries={entries}
      notice={<ConnectionNotice online={online} username={account.user.username} />}
      empty={
        <p className={styles.empty}>
          {isListCurrent
            ? 'Nothing is shared yet. Choose “Share” in the menu of a document, or open an invitation link.'
            : 'The list of shared documents has not been received from the server yet.'}
        </p>
      }
    />
  );
}

/** Asks for the current list when the library opens. True once the server has answered. */
function useRefreshedList(online: OnlineServices, { store }: AccountContext): boolean {
  const { sync } = online;
  const isActive = useObservable(sync, () => sync.activeStore === store);
  const [isCurrent, setIsCurrent] = useState(false);
  useEffect(() => {
    if (!isActive) return;
    let isMounted = true;
    void sync.refreshLibrary().then(() => {
      if (isMounted) setIsCurrent(sync.libraryError === null);
    });
    return () => {
      isMounted = false;
    };
  }, [sync, isActive]);
  return isCurrent;
}

/** Says why the list may be out of date, if it may be. */
function ConnectionNotice({ online, username }: { readonly online: OnlineServices; readonly username: string }) {
  const session = useSession();
  const isOnline = useIsOnline();
  const accountActions = useAccountActions();
  const libraryError = useObservable(online.sync, () => online.sync.libraryError);
  const tryAgain = (
    <Button onClick={() => void online.retryNow().catch((error: unknown) => console.error('Trying again failed', error))}>
      Try again
    </Button>
  );

  if (session?.status === 'expired') {
    return (
      <Notice tone="warning" live actions={<Button onClick={() => accountActions?.signIn()}>Sign in</Button>}>
        Your session has ended. You can still open and edit the documents on this device. Sign in as {username} to
        synchronize them.
      </Notice>
    );
  }
  if (!isOnline || session?.status === 'offline') {
    return (
      <Notice tone="info" live actions={isOnline ? tryAgain : undefined}>
        Offline. Documents that are available offline can be opened and edited. Changes are sent when the server can be
        reached again.
      </Notice>
    );
  }
  if (libraryError !== null) {
    return (
      <Notice tone="warning" live actions={tryAgain}>
        This list may be out of date. {libraryError}
      </Notice>
    );
  }
  return null;
}
