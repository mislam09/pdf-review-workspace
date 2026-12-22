import { Fragment, useEffect, useRef, useState } from 'react';
import { Importer } from '../library/importer';
import { LibraryPage } from '../library/LibraryPage';
import styles from './App.module.css';
import { AppNotices } from './AppNotices';
import { DocumentPage } from './DocumentPage';
import { ErrorBoundary } from './ErrorBoundary';
import { NotFoundPage } from './NotFoundPage';
import { OnlineUiContext, type OnlineUi } from './onlineUi';
import { useRoute, type Route } from './routes';
import { useServices } from './services';
import { useIgnoredFileDrops } from './useIgnoredFileDrops';

export function App({ onlineUi }: { readonly onlineUi: OnlineUi | null }) {
  const { local } = useServices();
  const route = useRoute();
  // Lives here rather than in the library, so that leaving the page does not lose its messages.
  const [importer] = useState(() => new Importer(local));
  const page = route.name === 'document' ? route.documentId : route.name;
  const content = useFocusOnPageChange(page);
  useIgnoredFileDrops();
  const WithAccountDialogs = onlineUi?.AccountDialogs ?? Fragment;

  return (
    <OnlineUiContext value={onlineUi}>
      <WithAccountDialogs>
        <div ref={content} tabIndex={-1} className={styles.content}>
          <ErrorBoundary page={page}>
            <Page route={route} importer={importer} onlineUi={onlineUi} />
          </ErrorBoundary>
        </div>
      </WithAccountDialogs>
      <AppNotices />
    </OnlineUiContext>
  );
}

interface PageProps {
  readonly route: Route;
  readonly importer: Importer;
  readonly onlineUi: OnlineUi | null;
}

function Page({ route, importer, onlineUi }: PageProps) {
  switch (route.name) {
    case 'library':
      return <LibraryPage importer={importer} />;
    case 'document':
      return <DocumentPage documentId={route.documentId} />;
    case 'invitation':
      return onlineUi ? <onlineUi.InvitationPage linkToken={route.token} /> : <NotFoundPage />;
    case 'unknown':
      return <NotFoundPage />;
  }
}

/**
 * Following a link inside the application changes the page without the browser noticing, so
 * keyboard and screen reader users would stay where the old link was. The new page's heading
 * receives the focus, or its container while the heading is still loading.
 */
function useFocusOnPageChange(page: string) {
  const content = useRef<HTMLDivElement>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    const heading = content.current?.querySelector('h1');
    if (heading) heading.tabIndex = -1;
    (heading ?? content.current)?.focus();
  }, [page]);
  return content;
}
