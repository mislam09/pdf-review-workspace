import { PageFrame } from './PageFrame';
import { usePageTitle } from './pageTitle';
import { libraryHref } from './routes';

/** For the local edition, where a document that is not stored here cannot be anywhere else. */
export function MissingDocument() {
  usePageTitle('Document not found');
  return (
    <PageFrame>
      <h1>This document is not on this device</h1>
      <p>It may have been removed, or the link was made in another browser. Documents are stored only where they were opened.</p>
      <p>
        <a href={libraryHref}>Go to your documents</a>
      </p>
    </PageFrame>
  );
}
