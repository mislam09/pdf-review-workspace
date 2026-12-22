// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { isSnapshot } from '../sync/support/fakeBrowser';
import { FakeServer, type FakeRequest, type ServerUser } from '../sync/support/fakeServer';
import { note } from '../sync/support/fixtures';
import { addLocalDocument, publish, TestBrowser, user } from './support/openApp';

vi.mock('../../src/review/ReviewWorkspace', () => import('./support/reviewWorkspaceStub'));

const isFile = ({ path }: FakeRequest): boolean => path.endsWith('/file');
const UNKNOWN_ID = '01a29fe7-64e9-79bd-888f-2abea64d8f5a';

let server: FakeServer;
let ana: ServerUser;
let ben: ServerUser;
let sharedId: string;

beforeEach(() => {
  server = new FakeServer();
  ana = server.addUser('ana');
  ben = server.addUser('ben');
  sharedId = server.addDocument(ana, [[ben, 'reviewer']]);
});

const openedReview = (documentId: string) =>
  waitFor(() => expect(screen.getByTestId('review')).toHaveProperty('dataset.documentId', documentId));

describe('a document on this device', () => {
  it('opens, names the browser tab and records the time', async () => {
    const browser = await TestBrowser.create(server);
    const { id } = await addLocalDocument(browser.local);
    await browser.openApp(documentHref(id));

    await screen.findByRole('heading', { name: 'Site plan' });
    expect(document.title).toBe('Site plan - PDF Review Workspace');
    await waitFor(async () => expect((await browser.local.getDocument(id))?.lastOpenedAt).not.toBeNull());
  });

  it('is followed to its new address when another tab publishes it', async () => {
    const browser = await TestBrowser.create(server, ana);
    const { id } = await addLocalDocument(browser.local);
    await browser.openApp(documentHref(id));
    await screen.findByRole('heading', { name: 'Site plan' });

    const otherTab = await browser.openTab();
    const documentId = await publish(otherTab, id);

    await openedReview(documentId);
    expect(location.hash).toBe(documentHref(documentId));
    await screen.findByText(/^The upload is complete/);
  });

  it('is found under the address it had before it was published, without calling that news', async () => {
    const browser = await TestBrowser.create(server, ana);
    const { id } = await addLocalDocument(browser.local);
    const documentId = await publish(await browser.openTab(), id);

    await browser.openApp(documentHref(id));

    await openedReview(documentId);
    expect(screen.queryByText(/^The upload is complete/)).toBeNull();
  });
});

describe('a shared document that is not on this device', () => {
  it('is downloaded and then opened', async () => {
    const browser = await TestBrowser.create(server, ben);
    await browser.openApp(documentHref(sharedId));
    await openedReview(sharedId);
    expect(document.title).toBe('Section 4 draft - PDF Review Workspace');
  });

  it('opens when its download arrives long after it was listed', async () => {
    const browser = await TestBrowser.create(server, ben);
    const file = browser.network.holdNext(isFile);
    await browser.openApp(documentHref(sharedId));
    await screen.findByRole('heading', { name: 'Section 4 draft' });
    await file.waiting;

    file.release();

    await openedReview(sharedId);
  });

  it('opens after signing in on its page', async () => {
    const browser = await TestBrowser.create(server);
    await browser.openApp(documentHref(sharedId));
    await screen.findByRole('heading', { name: 'This document is not on this device' });

    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Sign in' }));
    await user.type(screen.getByLabelText('Username'), 'ben');
    await user.type(screen.getByLabelText('Password'), `${ben.password}{Enter}`);

    await openedReview(sharedId);
  });

  it('can be left on the server by cancelling, and fetched later', async () => {
    const browser = await TestBrowser.create(server, ben);
    const answer = browser.network.holdNext(isSnapshot);
    const tab = await browser.openApp(documentHref(sharedId));
    await screen.findByText('Downloading to this device');

    await user.click(screen.getByRole('button', { name: 'Cancel download' }));
    answer.release();
    await screen.findByText(/^The download was cancelled/);
    expect((await tab.store.getDocument(sharedId))?.hasLocalCopy ?? false).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Download' }));
    await openedReview(sharedId);
  });

  it('says so while the server is out of reach, and opens when it is back', async () => {
    const browser = await TestBrowser.create(server, ben);
    await (await browser.openTab()).services.stop();
    browser.network.offline = true;
    await browser.openApp(documentHref(sharedId));
    await screen.findByText(/the server cannot be reached/);

    browser.network.offline = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await openedReview(sharedId);
  });

  it('names the account that the server does not offer it to', async () => {
    const browser = await TestBrowser.create(server, ben);
    await browser.openApp(documentHref(UNKNOWN_ID));
    await screen.findByText(/^The server does not offer this document to Ben\./);
    expect(screen.getByRole('link', { name: 'Go to your documents' })).toHaveProperty('hash', '#/');
  });
});

describe('losing access while the document is open', () => {
  it('keeps the copy, explains it and stops offering to share', async () => {
    const browser = await TestBrowser.create(server, ben);
    const tab = await browser.openApp(documentHref(sharedId));
    await screen.findByRole('button', { name: 'Share' });
    await new ReviewCommands(tab.store).createMark(sharedId, note('Only here'));

    server.setRole(sharedId, ben, null);

    await screen.findByText(/^The server no longer offers this document to your account/);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect(await screen.findByText('1 marks')).toBeTruthy();
  });

  it('lets people remove the copy after naming what is lost', async () => {
    const browser = await TestBrowser.create(server, ben);
    const tab = await browser.openApp(documentHref(sharedId));
    await screen.findByRole('button', { name: 'Share' });
    server.setRole(sharedId, ben, null);
    await screen.findByText(/^The server no longer offers/);
    await tab.services.sync.refreshLibrary();

    await user.click(screen.getByRole('button', { name: 'Remove from this device' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove from this device' });
    expect(dialog.textContent).toContain('cannot download it again');
    await user.click(within(dialog).getByRole('button', { name: 'Remove from this device' }));

    await screen.findByRole('heading', { name: 'Documents' });
    expect(await tab.store.readReview(sharedId)).toBeNull();
  });
});
