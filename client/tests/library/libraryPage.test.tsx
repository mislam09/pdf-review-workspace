// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SharedLibrary } from '../../src/auth/sharedLibrary';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { addLocalDocument, TestBrowser, user } from '../app/support/openApp';
import { fixture } from '../pdf/fixtures';
import { isUpload } from '../sync/support/fakeBrowser';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';
import { note } from '../sync/support/fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('../pdf/nodePdfjsAssets'));
vi.mock('../../src/review/ReviewWorkspace', () => import('../app/support/reviewWorkspaceStub'));

let server: FakeServer;
let ana: ServerUser;
let ben: ServerUser;

beforeEach(() => {
  server = new FakeServer();
  ana = server.addUser('ana');
  ben = server.addUser('ben');
});

const pdfFile = (name: string) => new File([fixture(name) as Uint8Array<ArrayBuffer>], name, { type: 'application/pdf' });
const choose = (...files: File[]) => fireEvent.change(screen.getByTestId('file-input'), { target: { files } });
const row = async (title: string) => (await screen.findByRole('link', { name: title })).closest('li')!;

async function chooseAction(title: string, action: string) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${title}` }));
  await user.click(screen.getByRole('menuitem', { name: action }));
  return screen.findByRole('dialog');
}

describe('opening files', () => {
  it('opens a single file at once', async () => {
    await (await TestBrowser.create(server)).openApp();
    await screen.findByRole('heading', { name: 'On this device' });
    choose(pdfFile('image-only.pdf'));
    await screen.findByTestId('review');
    expect(await screen.findByRole('heading', { name: 'image-only' })).toBeTruthy();
  });

  it('stays in the library for several files and lists the ones it refused', async () => {
    await (await TestBrowser.create(server)).openApp();
    await screen.findByRole('heading', { name: 'On this device' });
    choose(pdfFile('image-only.pdf'), pdfFile('corrupt.pdf'), pdfFile('rotated-cropped.pdf'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/This file was not added:.*corrupt\.pdf/);
    const list = await screen.findByRole('list', { name: 'On this device' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    // The button is gone. Without a new place for the focus, the keyboard would start over.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
  });

  it('accepts files dropped anywhere, and only files', async () => {
    await (await TestBrowser.create(server)).openApp();
    await screen.findByRole('heading', { name: 'On this device' });
    fireEvent.dragEnter(document.body, { dataTransfer: { types: ['text/plain'] } });
    expect(screen.queryByText('Drop PDF files to open them')).toBeNull();

    const dataTransfer = { types: ['Files'], files: [pdfFile('image-only.pdf')] };
    fireEvent.dragEnter(document.body, { dataTransfer });
    fireEvent.dragEnter(screen.getByRole('main'), { dataTransfer });
    fireEvent.dragLeave(document.body, { dataTransfer });
    expect(screen.getByText('Drop PDF files to open them')).toBeTruthy();
    fireEvent.drop(screen.getByRole('main'), { dataTransfer });
    await screen.findByTestId('review');
  });

  it('leaves a dialog and what was typed into it alone when a file is dropped', async () => {
    const browser = await TestBrowser.create(server);
    await addLocalDocument(browser.local);
    await browser.openApp();
    const dialog = await chooseAction('Site plan', 'Rename');
    await user.type(within(dialog).getByLabelText('Title'), ' of 2027');

    const dataTransfer = { types: ['Files'], files: [pdfFile('image-only.pdf')] };
    fireEvent.dragEnter(dialog, { dataTransfer });
    expect(screen.queryByText('Drop PDF files to open them')).toBeNull();
    // Cancelled, so that the browser does not open the file in place of the application.
    expect(fireEvent.drop(dialog, { dataTransfer })).toBe(false);
    expect(within(dialog).getByLabelText<HTMLInputElement>('Title').value).toBe('Site plan of 2027');
    expect(screen.queryByText(/^Checking/)).toBeNull();
  });

  it('brings the quickstart guide', async () => {
    const guide = readFileSync(join(import.meta.dirname, '../../public/quickstart.pdf'));
    const fetchGuide = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(guide));
    await (await TestBrowser.create(server)).openApp();
    await user.click(await screen.findByRole('button', { name: 'Open the quickstart guide' }));
    await screen.findByRole('heading', { name: 'Quickstart guide' });
    expect(fetchGuide).toHaveBeenCalledWith('/quickstart.pdf');
  });
});

describe('a local document', () => {
  it('is listed with its facts', async () => {
    const browser = await TestBrowser.create(server);
    const { id } = await addLocalDocument(browser.local);
    const commands = new ReviewCommands(browser.local);
    await commands.createMark(id, note('Open'));
    await commands.setResolved(id, await commands.createMark(id, note('Done')), true, 0);
    await browser.openApp();

    const item = await row('Site plan');
    expect(item.dataset).toMatchObject({ documentId: id, mode: 'local' });
    for (const text of ['12 pages', '1 open, 1 resolved', 'Available offline', 'Added']) {
      expect(within(item).getByText(text)).toBeTruthy();
    }
    // The file name says nothing new until the title differs from it.
    expect(within(item).queryByText('Site plan.pdf')).toBeNull();
  });

  it('can be renamed; the file keeps its name', async () => {
    const browser = await TestBrowser.create(server);
    await addLocalDocument(browser.local);
    await browser.openApp();
    const dialog = await chooseAction('Site plan', 'Rename');
    const title = within(dialog).getByLabelText('Title');
    await waitFor(() => expect(document.activeElement).toBe(title));
    await user.clear(title);
    await user.type(title, 'Plan of the site{Enter}');
    expect(within(await row('Plan of the site')).getByText('Site plan.pdf')).toBeTruthy();
  });

  it('keeps its title and leads back to the field when the new one cannot be used', async () => {
    const browser = await TestBrowser.create(server);
    await addLocalDocument(browser.local);
    await browser.openApp();
    const dialog = await chooseAction('Site plan', 'Rename');
    const title = within(dialog).getByLabelText('Title');
    await user.clear(title);
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(document.activeElement).toBe(title);
    expect(await row('Site plan')).toBeTruthy();
  });

  it('is called "being uploaded" only in the tab that uploads it', async () => {
    const browser = await TestBrowser.create(server, ana);
    const { id } = await addLocalDocument(browser.local);
    const tab = await browser.openApp();
    const upload = browser.network.holdNext(isUpload);
    const otherTab = await browser.openTab();
    const outcome = otherTab.services.publisher.publish(id);
    await upload.waiting;
    await within(await row('Site plan')).findByText('Upload not finished');

    const ownOutcome = tab.services.publisher.publish(id);
    await within(await row('Site plan')).findByText('Being uploaded');
    upload.release();
    await Promise.all([outcome, ownOutcome]);
    await waitFor(() => expect(screen.queryByText('Being uploaded')).toBeNull());
  });

  it('is removed only after the dialog has said what is lost', async () => {
    const browser = await TestBrowser.create(server);
    const { id } = await addLocalDocument(browser.local);
    const commands = new ReviewCommands(browser.local);
    await commands.createReply(id, await commands.createMark(id, note('A mark')), 'A reply');
    await browser.openApp();

    const dialog = await chooseAction('Site plan', 'Remove from this device');
    expect(dialog.textContent).toContain('permanently deletes the PDF, 1 mark, and 1 reply');
    await user.click(within(dialog).getByRole('button', { name: 'Remove from this device' }));
    await screen.findByRole('button', { name: 'Open the quickstart guide' });
    expect(await browser.local.getDocument(id)).toBeNull();
  });
});

describe('shared documents', () => {
  it('are explained in one line without an account', async () => {
    await (await TestBrowser.create(server)).openApp();
    expect(await screen.findByText(/^After you sign in, documents that you share/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Shared documents' })).toBeNull();
  });

  it('show the owner, the role and that the file is not here yet', async () => {
    server.addDocument(ana, [[ben, 'viewer']]);
    await (await TestBrowser.create(server, ben)).openApp();
    const item = await row('Section 4 draft');
    expect(item.dataset.mode).toBe('shared');
    expect(within(item).getByText('Ana').parentElement?.textContent).toBe('Owned by Ana');
    expect(within(item).getByText('Viewer')).toBeTruthy();
    expect(within(item).getByText('Not on this device')).toBeTruthy();
  });

  it('warn about unsynchronized changes before the copy is removed', async () => {
    const id = server.addDocument(ana);
    const browser = await TestBrowser.create(server, ana);
    const tab = await browser.openApp();
    await new SharedLibrary(tab.services.api).download(tab.store, id);
    browser.network.offline = true;
    await new ReviewCommands(tab.store).createMark(id, note('Not sent'));

    const dialog = await chooseAction('Section 4 draft', 'Remove from this device');
    expect(dialog.textContent).toContain('1 change made on this device has not reached the server and will be lost');
    await user.click(within(dialog).getByRole('button', { name: 'Discard changes and remove' }));
    await waitFor(async () => expect((await tab.store.getDocument(id))?.hasLocalCopy).toBe(false));
    expect(server.documents.has(id)).toBe(true);
  });

  it('tell the keyboard too why an action needs the server', async () => {
    server.addDocument(ana);
    await (await TestBrowser.create(server, ana)).openApp();
    await row('Section 4 draft');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => void vi.restoreAllMocks());
    act(() => void window.dispatchEvent(new Event('offline')));
    await user.click(screen.getByRole('button', { name: 'Actions for Section 4 draft' }));
    await user.keyboard('{End}');
    const remove = screen.getByRole('menuitem', { name: /^Delete for everyone/ });
    expect(document.activeElement).toBe(remove);
    expect(remove.ariaDisabled).toBe('true');
    expect(remove.textContent).toMatch(/connection|offline/i);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('are renamed and deleted for everyone', async () => {
    const id = server.addDocument(ana, [[ben, 'reviewer']]);
    await (await TestBrowser.create(server, ana)).openApp();
    const rename = await chooseAction('Section 4 draft', 'Rename');
    expect(rename.textContent).toContain('Everyone with access sees the new title');
    await user.clear(within(rename).getByLabelText('Title'));
    await user.type(within(rename).getByLabelText('Title'), 'Section 4{Enter}');
    await row('Section 4');
    expect(server.document(id).title).toBe('Section 4');

    const remove = await chooseAction('Section 4', 'Delete for everyone');
    expect(remove.textContent).toContain('cannot be undone');
    await user.click(within(remove).getByRole('button', { name: 'Delete for everyone' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Section 4' })).toBeNull());
    expect(server.documents.has(id)).toBe(false);
  });
});
