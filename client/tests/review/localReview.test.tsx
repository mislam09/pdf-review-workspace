// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeOpeningProblem } from '../../src/review/openingProblem';
import { StorageError } from '../../src/storage/errors';
import type { PublishRecord } from '../../src/storage/records';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { note } from '../sync/support/fixtures';
import { installBrowserFeatures } from './support/browserFeatures';
import { documentText, opening } from './support/engineStandIn';
import { noteSpot, textSelection } from './support/pageViewStandIn';
import { importLocalDocument, pageNumber, showWorkspace, threads, threadWith, tool } from './support/workspace';

vi.mock('../../src/pdf/engine', () => import('./support/engineStandIn'));
vi.mock('../../src/pdf/PdfPageView', () => import('./support/pageViewStandIn'));

let local: Awaited<ReturnType<typeof importLocalDocument>>;
const useToolOnPage = () => screen.findByRole('button', { name: 'Use the tool on the page' });
const button = (name: string) => screen.getByRole('button', { name });
/** Lets a test move the time of messages forward, together with the user who works in it. */
function controlTime() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true });
  onTestFinished(() => void vi.useRealTimers());
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}
async function letPass(ms: number): Promise<void> {
  // What was just drawn sets its timers first, which React does in a task of its own.
  await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
  act(() => void vi.advanceTimersByTime(ms));
}
const storedMarks = async () => (await local.store.readReview(local.documentId))?.marks ?? [];

beforeEach(async () => {
  installBrowserFeatures();
  documentText.pages = ['Alpha and beta', 'Nothing here', 'Beta and more beta'];
  textSelection.exists = false;
  noteSpot.point = [100, 200];
  local = await importLocalDocument();
});

afterEach(cleanup);

describe('making marks', () => {
  it('stores an area at once and offers the comment in its thread', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Highlight area'));
    await user.click(screen.getByRole('radio', { name: 'Blue' }));
    await user.click(await useToolOnPage());

    await user.click(await screen.findByRole('button', { name: 'Add comment' }));
    expect(await storedMarks()).toMatchObject([{ kind: 'area', color: 'blue', body: '' }]);
    await user.keyboard('First line{Enter}second line');
    await user.click(button('Save'));

    await waitFor(async () => expect(await storedMarks()).toMatchObject([{ body: 'First line\nsecond line' }]));
    await waitFor(() => expect(document.activeElement).toBe(button('Edit comment')));
  });

  it('stores a note only when it is saved', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    expect(await screen.findByRole('button', { name: 'Mark 1, yellow note' })).toBeDefined();

    await user.click(button('Save note'));
    expect(screen.getByText('Write something before you save the note.')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByLabelText('Comment'));
    expect(await storedMarks()).toEqual([]);

    await user.keyboard('Check this figure');
    await user.click(button('Save note'));
    await waitFor(() => expect(threads()).toHaveLength(1));
    expect(await storedMarks()).toMatchObject([{ kind: 'note', body: 'Check this figure' }]);
    await waitFor(() => expect(document.activeElement).toBe(button('Go to mark 1')));
  });

  it('drops a note with Escape and can bring its text back', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    await user.keyboard('Not so sure{Escape}');
    expect(screen.queryByRole('button', { name: 'Save note' })).toBeNull();
    expect(await storedMarks()).toEqual([]);

    await user.click(button('Restore text'));
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Not so sure');
  });

  it('brings the focus back to the text when the note is moved', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    await user.keyboard('Look');
    noteSpot.point = [300, 300];
    await user.click(await useToolOnPage());
    await user.keyboard(' here');
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Look here');
  });

  it('leads back to the page of a note that is being written', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    await user.click(button('Next page'));
    await waitFor(() => expect(pageNumber()).toBe(2));
    await user.click(button('Go to page 1'));
    await waitFor(() => expect(pageNumber()).toBe(1));
  });

  it('gives a new note the number that it keeps', async () => {
    await local.commands.createMark(local.documentId, note('On page one'));
    await local.commands.createMark(local.documentId, note('On page three', { pageIndex: 2 }));
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    expect(within(screen.getByRole('region', { name: 'New note' })).getByText('2')).toBeDefined();
    await user.keyboard('Between the two');
    await user.click(button('Save note'));
    await waitFor(async () => expect((await storedMarks()).map(({ number, body }) => [number, body])).toEqual([
      [1, 'On page one'],
      [2, 'Between the two'],
      [3, 'On page three'],
    ]));
  });

  it('says what is missing when "Highlight selection" has no selection', async () => {
    const { user } = await showWorkspace(local);
    await user.click(button('Highlight selection'));
    expect(screen.getByText(/Select text on the page first/)).toBeDefined();
    textSelection.exists = true;
    await user.click(button('Highlight selection'));
    await waitFor(async () => expect(await storedMarks()).toMatchObject([{ kind: 'highlight' }]));
  });

  it('takes the news about a saved mark away after a while, but not from under the keyboard', async () => {
    await showWorkspace(local);
    const user = controlTime();
    await user.click(tool('Highlight area'));
    await user.click(await useToolOnPage());
    await screen.findByText('Mark 1 saved on this device.');

    act(() => button('Close message').focus());
    await letPass(60_000);
    expect(document.activeElement).toBe(button('Close message'));
    act(() => tool('Select').focus());
    await letPass(10_000);
    expect(screen.queryByText('Mark 1 saved on this device.')).toBeNull();
  });

  it('returns to the Select tool with Escape', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Highlight text'));
    await user.keyboard('{Escape}');
    expect(tool('Select')).toHaveProperty('checked', true);
  });
});

describe('comments', () => {
  it('lists marks by number and page, and goes to the page of a chosen one', async () => {
    await local.commands.createMark(local.documentId, note('Last', { pageIndex: 2 }));
    await local.commands.createMark(local.documentId, note('First'));
    const { user } = await showWorkspace(local);
    await waitFor(() => expect(threads().map((thread) => thread.dataset.number)).toEqual(['1', '2']));
    expect(within(screen.getByRole('region', { name: 'Page 3' })).getByText('Last')).toBeDefined();
    await user.click(screen.getByText('Last'));
    expect(pageNumber()).toBe(3);
    expect(screen.getByRole('button', { name: 'Mark 2, yellow note' }).ariaPressed).toBe('true');
  });

  it('filters resolved discussions and says when that hides all of them', async () => {
    await local.commands.createMark(local.documentId, note('Settled soon'));
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('Settled soon'));
    await user.click(screen.getByRole('radio', { name: 'Unresolved 1' }));
    await user.click(button('Resolve'));
    expect(await screen.findByText('The only discussion is resolved.')).toBeDefined();
    expect(threads()).toHaveLength(0);
    // The button that was pressed is gone, so the focus has to be somewhere useful.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Comments' }));

    await user.click(button('Show all'));
    expect(within(threads()[0]!).getByText('Resolved')).toBeDefined();
  });

  it('shows a resolved mark that is chosen on the page although the filter hides it', async () => {
    const id = await local.commands.createMark(local.documentId, note('Settled'));
    await local.commands.setResolved(local.documentId, id, true, 1);
    const { user } = await showWorkspace(local);
    await user.click(screen.getByRole('radio', { name: /^Unresolved/ }));
    expect(threads()).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Mark 1, yellow note' }));
    expect(threads()).toHaveLength(1);
  });

  it('asks before replies are deleted along with a mark, but not for a mark alone', async () => {
    const alone = await local.commands.createMark(local.documentId, note('Alone'));
    const discussed = await local.commands.createMark(local.documentId, note('Discussed'));
    await local.commands.createReply(local.documentId, discussed, 'An answer');
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('Alone'));
    await user.click(button('Delete mark'));
    await waitFor(() => expect(threads()).toHaveLength(1));
    expect((await storedMarks()).map(({ id }) => id)).not.toContain(alone);
    expect(document.activeElement).toBe(button('Go to mark 1'));

    await user.click(screen.getByText('Discussed'));
    await user.click(button('Delete mark'));
    const dialog = screen.getByRole('dialog', { description: 'This also deletes 1 reply. It cannot be undone.' });
    expect(await storedMarks()).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Delete mark' }));
    await waitFor(async () => expect(await storedMarks()).toEqual([]));
  });

  it('stays on the page that is being read while a comment about another page is written', async () => {
    await local.commands.createMark(local.documentId, note('About page one'));
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('About page one'));
    await user.click(button('Reply'));
    await user.click(button('Next page'));
    await waitFor(() => expect(pageNumber()).toBe(2));
    await user.click(screen.getByRole('textbox', { name: 'Reply' }));
    await user.keyboard('See the next page');
    await user.click(button('Send reply'));
    expect(await screen.findByText('See the next page', { selector: 'article p' })).toBeDefined();
    expect(pageNumber()).toBe(2);
    await user.click(button('Go to mark 1'));
    await waitFor(() => expect(pageNumber()).toBe(1));
  });

  it('answers, edits and deletes replies', async () => {
    await local.commands.createMark(local.documentId, note('A question'));
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('A question'));
    const thread = await threadWith('A question');
    await user.click(thread.getByRole('button', { name: 'Reply' }));
    await user.keyboard('An answer');
    await user.click(thread.getByRole('button', { name: 'Send reply' }));
    // These buttons are there only once the reply is stored and its form is gone.
    await user.click(await thread.findByRole('button', { name: 'Edit reply' }));
    await user.clear(thread.getByRole('textbox', { name: 'Reply' }));
    await user.keyboard('A better answer');
    await user.click(thread.getByRole('button', { name: 'Save' }));
    expect(await thread.findByText('A better answer')).toBeDefined();
    await user.click(await thread.findByRole('button', { name: 'Delete reply' }));
    await waitFor(() => expect(thread.queryByText('A better answer')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(thread.getByRole('button', { name: 'Reply' })));
  });

  it('moves the focus to Reply even if a deleted reply disappears before the command returns', async () => {
    const markId = await local.commands.createMark(local.documentId, note('A question'));
    await local.commands.createReply(local.documentId, markId, 'An answer');
    const deleteReply = ReviewCommands.prototype.deleteReply;
    vi.spyOn(ReviewCommands.prototype, 'deleteReply').mockImplementation(async function (this: ReviewCommands, ...parameters) {
      await deleteReply.apply(this, parameters);
      await waitFor(() => expect(screen.queryByText('An answer')).toBeNull());
    });
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('A question'));
    const thread = await threadWith('A question');
    await user.click(await thread.findByRole('button', { name: 'Delete reply' }));
    await waitFor(() => expect(document.activeElement).toBe(thread.getByRole('button', { name: 'Reply' })));
  });

  it('changes the color of a mark', async () => {
    await local.commands.createMark(local.documentId, note('Colored'));
    const { user } = await showWorkspace(local);
    await user.click(await screen.findByText('Colored'));
    await user.click(button('Change color'));
    expect(screen.getByRole('menuitemradio', { name: 'Yellow' }).ariaChecked).toBe('true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Green' }));
    await waitFor(async () => expect(await storedMarks()).toMatchObject([{ color: 'green' }]));
  });

  it('shows text as text, whatever it contains', async () => {
    await local.commands.createMark(local.documentId, note('<img src=x onerror=alert(1)> & <b>bold</b>'));
    await showWorkspace(local);
    expect(await screen.findByText('<img src=x onerror=alert(1)> & <b>bold</b>')).toBeDefined();
    expect(document.querySelector('article img, article b')).toBeNull();
  });
});

describe('pages and search', () => {
  it('corrects page numbers and turns pages from the page view', async () => {
    const { user } = await showWorkspace(local);
    const field = screen.getByRole('textbox', { name: 'Page' });
    await user.clear(field);
    await user.type(field, '99{Enter}');
    await waitFor(() => expect(pageNumber()).toBe(3));
    expect(field).toHaveProperty('value', '3');
    screen.getByRole('group', { name: 'Page view' }).focus();
    await user.keyboard('{PageUp}');
    await waitFor(() => expect(pageNumber()).toBe(2));
    await user.keyboard('{ArrowLeft}{PageDown}{PageDown}{PageDown}');
    await waitFor(() => expect(pageNumber()).toBe(3));
  });

  it('keeps turning pages when the focus was on a mark, which goes away with its page', async () => {
    await local.commands.createMark(local.documentId, note('On page one'));
    const { user } = await showWorkspace(local);
    (await screen.findByRole('button', { name: 'Mark 1, yellow note' })).focus();
    await user.keyboard('{PageDown}');
    await waitFor(() => expect(pageNumber()).toBe(2));
    await user.keyboard('{PageDown}');
    await waitFor(() => expect(pageNumber()).toBe(3));
  });

  it('goes from match to match across pages', async () => {
    const { user } = await showWorkspace(local);
    await user.keyboard('{Control>}f{/Control}');
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search in document' }));
    await user.keyboard('BETA');
    expect(await screen.findByText('1 of 3')).toBeDefined();
    await user.keyboard('{Enter}');
    expect(screen.getByText('2 of 3')).toBeDefined();
    await waitFor(() => expect(pageNumber()).toBe(3));
    await user.keyboard('{Enter}{Enter}');
    expect(screen.getByText('1 of 3')).toBeDefined();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(screen.getByText('3 of 3')).toBeDefined();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
  });

  it('distinguishes a word that is not there from a document without text', async () => {
    const { user, unmount } = await showWorkspace(local);
    await user.type(screen.getByRole('searchbox'), 'zebra');
    expect(await screen.findByText('No results')).toBeDefined();
    unmount();

    documentText.pages = ['', ''];
    await showWorkspace(local);
    await user.type(screen.getByRole('searchbox'), 'zebra');
    expect(await screen.findByText(/no searchable text/)).toBeDefined();
    expect(screen.queryByText('No results')).toBeNull();
  });
});

describe('narrow screens', () => {
  beforeEach(() => installBrowserFeatures({ narrow: true }));

  it('opens the comments as a drawer and closes them with Escape', async () => {
    await local.commands.createMark(local.documentId, note('In the drawer'));
    const { user } = await showWorkspace(local);
    expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Comments, 1' }));
    expect(screen.getByText('In the drawer')).toBeDefined();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Comments' })).toBeNull();
    expect(document.activeElement).toBe(button('Comments, 1'));
  });

  it('leaves room for the page while a note is written, and leads on to the comment of a new area', async () => {
    await local.commands.createMark(local.documentId, note('Not needed now'));
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDefined();
    expect(threads()).toHaveLength(0);
    await user.keyboard('{Escape}');

    await user.click(tool('Highlight area'));
    await user.click(await useToolOnPage());
    expect(await screen.findByText('Mark 2 saved on this device.')).toBeDefined();
    await user.click(button('Add comment'));
    expect(document.activeElement).toBe(screen.getByLabelText('Comment'));
    await user.keyboard('About this area');
    await user.click(button('Close comments'));
    await user.click(button('Comments, 2, unsaved text'));
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'About this area');
  });

  it('offers a comment on a new area for as long as it takes', async () => {
    await showWorkspace(local);
    const user = controlTime();
    await user.click(tool('Highlight area'));
    await user.click(await useToolOnPage());
    await screen.findByRole('button', { name: 'Add comment' });
    await letPass(60_000);
    expect(screen.getByRole('button', { name: 'Add comment' })).toBeDefined();
  });

  it('offers discarded text over the page while the comments are closed', async () => {
    const { user } = await showWorkspace(local);
    await user.click(tool('Add note'));
    await user.click(await useToolOnPage());
    await user.keyboard('Not so sure');
    await user.click(button('Cancel'));
    await user.click(button('Restore text'));
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Not so sure');

    await user.click(button('Cancel'));
    await user.click(button('Close message'));
    expect(screen.queryByRole('button', { name: 'Restore text' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Page view' }));
  });
});

describe('states of the document', () => {
  it('explains why marks cannot be changed while the document is uploaded', async () => {
    await local.commands.createMark(local.documentId, note('Frozen'));
    const { user } = await showWorkspace(local);
    const scope = local.store.scope(local.documentId);
    const publish: PublishRecord = {
      attemptId: 'attempt-1',
      ownerUserId: 'user-1',
      sharedId: null,
      stage: 'uploading',
      startedAt: '2026-01-05T09:00:00.000Z',
      error: null,
      cancelRequested: false,
    };
    await act(() => scope.transact(() => scope.patchDocument({ publish })));
    expect(await screen.findByText('Marks cannot be changed while the document is being uploaded.')).toBeDefined();
    expect(screen.queryByRole('radiogroup', { name: 'Tool' })).toBeNull();
    await user.click(await screen.findByText('Frozen'));
    expect(screen.queryByRole('button', { name: 'Edit comment' })).toBeNull();
  });

  it('reads notices out once, with the open document', async () => {
    let open = (): void => undefined;
    opening.gate = new Promise((resolve) => (open = resolve));
    onTestFinished(() => void (opening.gate = null));
    const view = showWorkspace({ ...local, notices: <p role="status">Upload paused.</p> });
    await screen.findByRole('heading', { level: 1, name: 'report' });
    expect(screen.getByText('Opening the document')).toBeDefined();
    expect(screen.queryByText('Upload paused.')).toBeNull();
    open();
    await view;
    expect(screen.getByText('Upload paused.')).toBeDefined();
  });

  it('offers another attempt when the document cannot be opened', async () => {
    const consoleError = vi.spyOn(console, 'error').mockReturnValue();
    opening.error = new Error('Worker crashed');
    const view = showWorkspace(local);
    expect(await screen.findByRole('heading', { name: 'The document could not be displayed' })).toBeDefined();
    expect(consoleError).toHaveBeenCalledOnce();
    opening.error = null;
    screen.getByRole('button', { name: 'Try again' }).click();
    await view;
    expect(pageNumber()).toBe(1);
  });

  it('says that the document is gone only if it stays gone', async () => {
    await showWorkspace(local);
    await act(() => local.store.removeLocalCopy(local.documentId));
    await waitFor(() => expect(screen.queryByTestId('pdf-page')).toBeNull());
    // At the end of an upload the document moves to a new place, and this would be read out for nothing.
    expect(screen.queryByText('This document is not on this device')).toBeNull();
    expect(await screen.findByText('This document is not on this device')).toBeDefined();
  });

  it('says what is wrong with a stored file, and never that it is there when it is not', () => {
    const damaged = Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' });
    expect(describeOpeningProblem(damaged)).toMatch(/^The stored file is damaged or incomplete\. The file and its marks/);
    expect(describeOpeningProblem(new StorageError('not_found'))).toMatch(/^The file is missing .* marks and comments are still there\.$/);
  });
});
