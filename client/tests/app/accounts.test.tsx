// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import type { FakeRequest } from '../sync/support/fakeServer';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';
import { note } from '../sync/support/fixtures';
import { isPush } from '../sync/support/fakeBrowser';
import { SharedLibrary } from '../../src/auth/sharedLibrary';
import { TestBrowser, user } from './support/openApp';

vi.mock('../../src/review/ReviewWorkspace', () => import('./support/reviewWorkspaceStub'));

const isLogin = ({ path }: FakeRequest): boolean => path === 'auth/login';

let server: FakeServer;
let ana: ServerUser;

beforeEach(() => {
  server = new FakeServer();
  ana = server.addUser('ana');
});

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const openMenu = async (name: string) => user.click(await screen.findByRole('button', { name }));

async function openSignIn(browser: TestBrowser) {
  await browser.openApp();
  await user.click(await screen.findByRole('button', { name: 'Sign in' }));
  return screen.findByRole('dialog', { name: 'Sign in' });
}

describe('signing in', () => {
  it('keeps the username after a wrong password and lets people try again', async () => {
    const dialog = await openSignIn(await TestBrowser.create(server));
    await user.type(field('Username'), 'ana');
    await user.type(field('Password'), 'not this one{Enter}');

    await within(dialog).findByRole('alert');
    expect(field('Username').value).toBe('ana');

    await user.clear(field('Password'));
    await user.type(field('Password'), `${ana.password}{Enter}`);
    await screen.findByRole('button', { name: 'Ana' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves the keyboard on the button that sent a wrong password', async () => {
    const browser = await TestBrowser.create(server);
    const dialog = await openSignIn(browser);
    const answer = browser.network.holdNext(isLogin);
    await user.type(field('Username'), 'ana');
    await user.type(field('Password'), 'not this one');
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Sign in' });
    await user.click(submit);
    await answer.waiting;
    // A disabled button would lose the focus.
    expect([submit.disabled, submit.ariaDisabled]).toEqual([false, 'true']);
    await user.click(submit);
    answer.release();
    await within(dialog).findByRole('alert');
    expect(browser.network.count(isLogin)).toBe(1);
    expect(document.activeElement).toBe(submit);
  });

  it('ignores the space that phone keyboards add after a name', async () => {
    await openSignIn(await TestBrowser.create(server));
    await user.type(field('Username'), 'ana ');
    await user.type(field('Password'), `${ana.password}{Enter}`);
    await screen.findByRole('button', { name: 'Ana' });
  });

  it('asks for what is missing before it sends anything', async () => {
    const browser = await TestBrowser.create(server);
    const dialog = await openSignIn(browser);
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));

    expect(within(dialog).getByText('Enter your username.')).toBeTruthy();
    expect(document.activeElement).toBe(field('Username'));
    expect(browser.network.count(isLogin)).toBe(0);
  });

  it('tells how long to wait after too many attempts', async () => {
    const browser = await TestBrowser.create(server);
    const dialog = await openSignIn(browser);
    browser.network.failNext(isLogin, 429, { 'Retry-After': '40' });
    await user.type(field('Username'), 'ana');
    await user.type(field('Password'), 'anything{Enter}');
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/40 seconds/);
  });
});

describe('creating an account', () => {
  async function openCreate(browser: TestBrowser) {
    const dialog = await openSignIn(browser);
    await user.click(within(dialog).getByRole('button', { name: 'Create account' }));
    return screen.findByRole('dialog', { name: 'Create account' });
  }

  it('states the rules first and shows the errors of the server next to their fields', async () => {
    const dialog = await openCreate(await TestBrowser.create(server));
    expect(dialog.textContent).toContain('At least 10 characters');
    expect(dialog.textContent).toContain('no way to recover or reset a forgotten password');
    expect(field('Password').autocomplete).toBe('new-password');

    await user.type(field('Username'), 'cleo');
    await user.type(field('Display name'), 'Cleo Marsh');
    await user.type(field('Password'), 'short{Enter}');
    await waitFor(() => expect(field('Password').getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(field('Password'));
    expect([field('Username').value, field('Display name').value]).toEqual(['cleo', 'Cleo Marsh']);

    await user.type(field('Password'), ' but longer now{Enter}');
    await screen.findByRole('button', { name: 'Cleo Marsh' });
  });

  it('points at the username when it is taken', async () => {
    await openCreate(await TestBrowser.create(server));
    await user.type(field('Username'), 'ana');
    await user.type(field('Display name'), 'Another Ana');
    await user.type(field('Password'), 'long enough to pass{Enter}');
    await screen.findByText('This username is taken. Choose another one.');
    expect(document.activeElement).toBe(field('Username'));
  });
});

describe('signing out', () => {
  let browser: TestBrowser;
  let documentId: string;

  /** Opens the library with a downloaded document and, if asked for, a change that cannot be sent. */
  async function openWithDocument({ pending }: { pending: boolean }) {
    browser = await TestBrowser.create(server, ana);
    documentId = server.addDocument(ana);
    const tab = await browser.openApp();
    await new SharedLibrary(tab.services.api).download(tab.store, documentId);
    if (pending) {
      browser.network.intercept = (request, forward) => (isPush(request) ? new Response('', { status: 503 }) : forward());
      await new ReviewCommands(tab.store).createMark(documentId, note('Not sent yet'));
    }
    await screen.findByRole('link', { name: 'Section 4 draft' });
    return tab;
  }

  async function chooseSignOut() {
    await openMenu('Ana');
    await user.click(screen.getByRole('menuitem', { name: /^Sign out/ }));
  }

  it('happens at once when everything is on the server', async () => {
    await openWithDocument({ pending: false });
    await chooseSignOut();
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByRole('link', { name: 'Section 4 draft' })).toBeNull();
    expect(await browser.db.documents.count()).toBe(0);
  });

  it('names the changes that would be lost and keeps them on Cancel', async () => {
    const tab = await openWithDocument({ pending: true });
    await chooseSignOut();
    const dialog = await screen.findByRole('dialog', { name: 'Sign out and lose changes?' });
    await within(dialog).findByText(/1 change has not reached the server and would be lost/);
    // Read out together with the title.
    expect(screen.getByRole('dialog', { description: /would be lost/ })).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'Export review' })).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await tab.store.unsynchronizedCount(documentId)).toBe(1);
  });

  it('discards them only when told to', async () => {
    await openWithDocument({ pending: true });
    await chooseSignOut();
    await user.click(await screen.findByRole('button', { name: 'Discard changes and sign out' }));
    await screen.findByRole('button', { name: 'Sign in' });
    expect(server.state(documentId).annotations).toEqual([]);
  });

  it('explains why it needs the server when there is no connection', async () => {
    await openWithDocument({ pending: false });
    browser.network.offline = true;
    await chooseSignOut();
    const dialog = await screen.findByRole('dialog', { name: 'Sign out', description: /you are still signed in/ });

    browser.network.offline = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Sign in' });
  });

  it('is noticed by a tab that was signed out elsewhere', async () => {
    await openWithDocument({ pending: false });
    const otherTab = await browser.openTab();
    await otherTab.services.session.logout();
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByRole('link', { name: 'Section 4 draft' })).toBeNull();
  });

  it('is not the same as an ended session, which keeps the documents', async () => {
    const tab = await openWithDocument({ pending: false });
    browser.network.userId = null;
    await tab.services.sync.refreshLibrary();
    await screen.findByText(/^Your session has ended/);
    expect(screen.getByRole('link', { name: 'Section 4 draft' })).toBeTruthy();

    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Sign in' }));
    expect(field('Username').value).toBe('ana');
    await user.type(field('Password'), `${ana.password}{Enter}`);
    await waitFor(() => expect(screen.queryByText(/^Your session has ended/)).toBeNull());
  });
});
