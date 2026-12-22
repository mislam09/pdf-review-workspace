// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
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

  it('revokes an invitation, which also takes its link off the screen', async () => {
    const dialog = await openShareDialog(await TestBrowser.create(server, ana), documentId);
    await user.click(await within(dialog).findByRole('button', { name: 'Create invitation link' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Revoke' }));
    await within(dialog).findByText(/^None\. An invitation leaves this list/);
    expect(within(dialog).queryByLabelText('Invitation link')).toBeNull();
    expect(server.invitations.list(documentId)[0]?.status).toBe('revoked');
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
