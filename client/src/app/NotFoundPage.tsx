import { PageFrame } from './PageFrame';
import { usePageTitle } from './pageTitle';
import { libraryHref } from './routes';

export function NotFoundPage() {
  usePageTitle('Page not found');
  return (
    <PageFrame>
      <h1>Page not found</h1>
      <p>This address does not lead to anything in the application. It may be incomplete.</p>
      <p>
        <a href={libraryHref}>Go to your documents</a>
      </p>
    </PageFrame>
  );
}
