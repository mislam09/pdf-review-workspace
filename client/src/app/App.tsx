import { DocumentPage } from './DocumentPage';
import { libraryHref, useRoute } from './routes';
import { LibraryPage } from '../library/LibraryPage';

export function App() {
  const route = useRoute();
  switch (route.name) {
    case 'library':
      return <LibraryPage />;
    case 'document':
      return <DocumentPage key={route.documentId} documentId={route.documentId} />;
    case 'invitation':
    case 'unknown':
      return (
        <main>
          <h1>Page not found</h1>
          <a href={libraryHref}>Go to your documents</a>
        </main>
      );
  }
}
