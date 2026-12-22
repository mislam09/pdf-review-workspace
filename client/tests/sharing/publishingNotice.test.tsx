// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
import { addLocalDocument, TestBrowser, user } from '../app/support/openApp';
import { isComplete, isUpload } from '../sync/support/fakeBrowser';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';

vi.mock('../../src/review/ReviewWorkspace', () => import('../app/support/reviewWorkspaceStub'));

let server: FakeServer;
let ana: ServerUser;
let browser: TestBrowser;
let documentId: string;

beforeEach(async () => {
  server = new FakeServer();
  ana = server.addUser('ana');
  browser = await TestBrowser.create(server, ana);
  documentId = (await addLocalDocument(browser.local)).id;
});

async function startUpload() {
  const tab = await browser.openApp(documentHref(documentId));
  await user.click(await screen.findByRole('button', { name: 'Share' }));
  await user.click(await screen.findByRole('button', { name: 'Upload and share' }));
  return tab;
}

describe('uploading', () => {
  it('shows its progress in the document, where it can be cancelled', async () => {
    const upload = browser.network.holdNext(isUpload);
    await startUpload();
    await upload.waiting;
    await screen.findByText('Uploading the PDF');
    expect(screen.getByRole('progressbar', { name: 'Uploading the PDF' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
    upload.release();
    await screen.findByRole('button', { name: 'Share' });
    expect((await browser.local.getDocument(documentId))?.publish).toBeNull();
    expect(server.documents.size).toBe(0);
  });

  it('gives the reason when it stops, and continues to the same document', async () => {
    browser.network.failNext(isComplete, 507);
    await startUpload();
    await screen.findByText('Upload paused.');
    expect(server.documents.size).toBe(1);

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText(/^The upload is complete/);
    expect(server.documents.size).toBe(1);
  });

  it('is still there after the browser was closed in the middle', async () => {
    browser.network.failNext(isComplete, 507);
    const firstTab = await browser.openTab();
    await firstTab.services.publisher.publish(documentId).catch(() => undefined);
    await firstTab.services.stop();
    browser.network.userId = null;

    await browser.openApp(documentHref(documentId));
    await screen.findByText('Upload paused.');
    const review = screen.getByTestId('review');
    expect(review.textContent).toMatch(/not signed in|session has ended/i);
    expect(within(review).getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(within(review).queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('can be cancelled after it stopped', async () => {
    browser.network.failNext(isComplete, 507);
    await startUpload();
    await screen.findByText('Upload paused.');
    await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
    await screen.findByRole('button', { name: 'Share' });
    await waitFor(() => expect(server.documents.size).toBe(0));
  });
});
