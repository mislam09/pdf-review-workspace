import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { ServicesContext } from '../../../src/app/services';
import { ReviewWorkspace } from '../../../src/review/ReviewWorkspace';
import { ProfileStore } from '../../../src/storage/profileStore';
import { ReviewCommands } from '../../../src/storage/reviewCommands';
import { openTestDb, tickingEnvironment } from '../../sync/support/fixtures';

/** A document that exists only on this device, opened for the first time. */
export async function importLocalDocument() {
  const db = await openTestDb();
  const store = ProfileStore.local(db, tickingEnvironment());
  const { id: documentId } = await store.importDocument({
    file: new Blob(['%PDF-1.7 placeholder']),
    originalName: 'report.pdf',
    pageCount: 3,
  });
  return { store, documentId, commands: new ReviewCommands(store) };
}

type WorkspaceProps = ComponentProps<typeof ReviewWorkspace>;

/** Shows the review page and waits until the document is open. */
export async function showWorkspace(props: Pick<WorkspaceProps, 'store' | 'documentId'> & Partial<WorkspaceProps>) {
  const services = { db: props.store.db, local: ProfileStore.local(props.store.db), online: null };
  const view = render(
    <ServicesContext value={services}>
      <ReviewWorkspace onShare={null} onSignIn={null} notices={null} {...props} />
    </ServicesContext>,
  );
  await screen.findByTestId('pdf-page');
  return { user: userEvent.setup(), ...view };
}

export const tool = (name: string) => screen.getByRole('radio', { name });
export const pageNumber = () => Number(screen.getByTestId('pdf-page').dataset.pageIndex) + 1;
export const threads = () => screen.queryAllByRole('article');
export const threadWith = async (text: string) => {
  const element = await screen.findByText(text, { selector: 'article *' });
  return within(element.closest('article')!);
};
