// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
import { SharedLibrary } from '../../src/auth/sharedLibrary';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { addLocalDocument, TestBrowser, user } from '../app/support/openApp';
import { isUpload } from '../sync/support/fakeBrowser';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';
import { note } from '../sync/support/fixtures';

vi.mock('../../src/review/ReviewWorkspace', () => import('../app/support/reviewWorkspaceStub'));

let server: FakeServer;
let ana: ServerUser;
let ben: ServerUser;

beforeEach(() => {
  server = new FakeServer();
  ana = server.addUser('ana');
  ben = server.addUser('ben');
});

async function openShareDialog(browser: TestBrowser, documentId: string) {
  await browser.openApp(documentHref(documentId));
  await user.click(await screen.findByRole('button', { name: 'Share' }));
  return screen.findByRole('dialog', { name: 'Share document' });
}

describe('sharing a local document', () => {
  it('says what is uploaded and where, and does nothing before the explicit yes', async () => {
    const browser = await TestBrowser.create(server, ana);
    const { id } = await addLocalDocument(browser.local);
    const commands = new ReviewCommands(browser.local);
    await commands.createReply(id, await commands.createMark(id, note('A mark')), 'A reply');

    const dialog = await openShareDialog(browser, id);
    expect(dialog.textContent).toContain('uploads the original PDF and 1 mark with 1 reply to the server at localhost:3000');
    expect(dialog.textContent).toContain('sign in there with the same account');
    expect(browser.network.count(isUpload)).toBe(0);

    await user.click(within(dialog).getByRole('button', { name: 'Upload and share' }));
    await user.click(await screen.findByRole('button', { name: 'Invite people' }));
    await screen.findByRole('list', { name: 'People with access' });
    expect(server.documents.size).toBe(1);
  });

  it('asks for an account first and keeps the question open meanwhile', async () => {
    const browser = await TestBrowser.create(server);
    const { id } = await addLocalDocument(browser.local);
    const dialog = await openShareDialog(browser, id);
    expect(within(dialog).queryByRole('button', { name: 'Upload and share' })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await user.type(screen.getByLabelText('Username'), 'ana');
    await user.type(screen.getByLabelText('Password'), `${ana.password}{Enter}`);

    expect(await within(dialog).findByRole('button', { name: 'Upload and share' })).toHaveProperty('disabled', false);
    expect(browser.network.count(isUpload)).toBe(0);
  });

  it('does not ask for an account when only the connection is missing', async () => {
    const browser = await TestBrowser.create(server, ana);
    const { id } = await addLocalDocument(browser.local);
    await (await browser.openTab()).services.stop();
    browser.network.offline = true;
    const dialog = await openShareDialog(browser, id);
    expect(dialog.textContent).toContain('The server cannot be reached.');
    expect(dialog.textContent).not.toContain('account on this server');
    expect(within(dialog).queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Upload and share' })).toHaveProperty('disabled', true);

    browser.network.offline = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Upload and share' })).toHaveProperty('disabled', false));
  });
});

describe('the owner of a shared document', () => {
  let documentId: string;

  beforeEach(() => {
    documentId = server.addDocument(ana, [[ben, 'reviewer']]);
  });

  const invitations = () => screen.findByRole('list', { name: 'Unused invitations' });

  it('creates a link that is shown once, with its role and expiry', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.selectOptions(await within(dialog).findByLabelText('Role'), 'Viewer');
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation link' }));

    const link = await within(dialog).findByLabelText<HTMLInputElement>('Invitation link');
    expect(link.value).toMatch(/^http:\/\/localhost:3000\/#\/invite\/[\w-]{43}$/);
    expect(link.readOnly).toBe(true);
    const [entry] = within(await invitations()).getAllByRole('listitem');
    expect(entry?.textContent).toMatch(/Viewer.*expires/);
    expect(entry?.textContent).not.toContain(link.value.split('/').pop());
  });

  it('copies the link, or selects it where the clipboard cannot be used', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce().mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    onTestFinished(() => void Reflect.deleteProperty(navigator, 'clipboard'));
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    const link = await within(dialog).findByLabelText<HTMLInputElement>('Invitation link');

    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    await within(dialog).findByText('Copied.');
    expect(writeText).toHaveBeenCalledWith(link.value);

    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    await within(dialog).findByText(/did not allow copying/);
    expect([link.selectionStart, link.selectionEnd]).toEqual([0, link.value.length]);
  });

  it('leads the keyboard on to what an action has changed', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    expect(document.activeElement).toBe(await within(dialog).findByLabelText('Invitation link'));

    const remove = within(dialog).getByRole('button', { name: 'Remove access for Ben' });
    await user.click(remove);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(remove);
  });

  it('revokes an invitation, which also takes its link off the screen', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Revoke' }));
    await within(dialog).findByText(/^None\. An invitation leaves this list/);
    expect(within(dialog).queryByLabelText('Invitation link')).toBeNull();
    expect(server.invitations.list(documentId)[0]?.status).toBe('revoked');
  });

  it('takes a link off the screen once somebody has used it', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    const link = await within(dialog).findByLabelText<HTMLInputElement>('Invitation link');
    const { members } = server.document(documentId);
    const invited = { id: documentId, title: 'Section 4 draft', ownerName: 'Ana', members };
    server.invitations.accept(link.value.split('/').pop()!, invited, server.addUser('cleo'));

    window.dispatchEvent(new Event('focus'));
    await within(dialog).findByText('Cleo');
    expect(within(dialog).queryByLabelText('Invitation link')).toBeNull();
  });

  it('is asked to sign in again after the session ended, and sees no names until then', async () => {
    const browser = await TestBrowser.create(server, ana);
    const dialog = await openShareDialog(browser, documentId);
    await within(dialog).findByText('Ben');
    browser.network.userId = null;
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation link' }));

    await within(dialog).findByText(/^Your session has ended/);
    expect(within(dialog).queryByText('Ben')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Create invitation link' })).toBeNull();
  });

  it('is told about a missing connection rather than asked to sign in', async () => {
    const browser = await TestBrowser.create(server, ana);
    const tab = await browser.openTab();
    await new SharedLibrary(tab.services.api).download(tab.store, documentId);
    await tab.services.stop();
    browser.network.offline = true;
    const dialog = await openShareDialog(browser, documentId);
    await within(dialog).findByText(/^The server cannot be reached/);
    expect(within(dialog).queryByRole('button', { name: 'Sign in' })).toBeNull();

    browser.network.offline = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await within(dialog).findByText('Ben');
  });

  it('offers no change that needs the server while it cannot be reached', async () => {
    const browser = await TestBrowser.create(server, ana);
    const dialog = await openShareDialog(browser, documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    await within(dialog).findByRole('button', { name: 'Revoke' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove access for Ben' }));
    const changes = ['Create invitation link', 'Revoke', 'Remove access for Ben', 'Remove access'].map((name) =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name }),
    );
    expect(changes.map((button) => button.disabled)).toEqual([false, false, false, false]);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onTestFinished(() => void vi.restoreAllMocks());
    window.dispatchEvent(new Event('offline'));
    await within(dialog).findByText(/^The server cannot be reached/);
    expect(changes.map((button) => button.disabled)).toEqual([true, true, true, true]);
  });

  it('removes a person only after reading what that means', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Remove access for Ben' }));
    expect(dialog.textContent).toContain('A copy they have already downloaded stays on their device');
    expect(server.document(documentId).members.has(ben.id)).toBe(true);

    await user.click(within(dialog).getByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(within(dialog).queryByText('Ben')).toBeNull());
    expect(server.document(documentId).members.has(ben.id)).toBe(false);
  });

  it('sees who accepted an invitation when returning to the window', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    const people = await within(dialog).findByRole('list', { name: 'People with access' });
    expect(within(people).getAllByRole('listitem')).toHaveLength(2);
    server.setRole(documentId, server.addUser('cleo'), 'viewer');
    window.dispatchEvent(new Event('focus'));
    await within(people).findByText('Cleo');
  });
});

describe('somebody who is not the owner', () => {
  it('sees the people but no controls', async () => {
    const documentId = server.addDocument(ana, [[ben, 'viewer']]);
    const dialog = await openShareDialog(await TestBrowser.create(server, ben), documentId);
    const people = await within(dialog).findByRole('list', { name: 'People with access' });
    expect(within(people).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['AnaanaOwner', 'Ben (you)benViewer']);
    expect(dialog.textContent).toContain('Only the owner, Ana, can invite people and remove access.');
    expect(within(dialog).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close', 'Close']);
  });
});
