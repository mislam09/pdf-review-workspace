// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
import { ReviewCommands } from '../../src/storage/reviewCommands';
import { Publisher } from '../../src/sync/publish';
import { addLocalDocument, TestBrowser, user } from '../app/support/openApp';
import { isComplete, isPush, isUpload } from '../sync/support/fakeBrowser';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';
import { note } from '../sync/support/fixtures';

vi.mock('../../src/review/ReviewWorkspace', () => import('../app/support/reviewWorkspaceStub'));

let server: FakeServer;
let ana: ServerUser;
let browser: TestBrowser;
let documentId: string;

afterEach(() => void vi.restoreAllMocks());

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

  it('is never called unfinished on the way to its end', async () => {
    const seen = new Set<string>();
    const observer = new MutationObserver(() => seen.add(document.body.textContent));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    onTestFinished(() => observer.disconnect());
    await startUpload();
    await screen.findByText(/^The upload is complete/);
    expect([...seen].filter((text) => text.includes('Upload not finished'))).toEqual([]);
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

  it('is not called paused while another tab is working on it', async () => {
    const upload = browser.network.holdNext(isUpload);
    const otherTab = await browser.openTab();
    const outcome = otherTab.services.publisher.publish(documentId);
    await upload.waiting;
    vi.spyOn(Publisher.prototype, 'resumeInterrupted').mockResolvedValue();
    await browser.openApp(documentHref(documentId));
    await screen.findByText('Upload not finished.');
    expect(screen.getByTestId('review').textContent).toContain('It may still be running in another tab.');

    upload.release();
    expect((await outcome).status).toBe('published');
    await waitFor(() => expect(screen.getByTestId('review').dataset.documentId).not.toBe(documentId));
  });

  it('says what stays on the server if it is cancelled without a connection', async () => {
    await new ReviewCommands(browser.local).createMark(documentId, note('A mark'));
    browser.network.failNext(isPush, 503);
    await startUpload();
    await screen.findByText('Upload paused.');
    expect(screen.getByTestId('review').textContent).not.toContain('unfinished copy');

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(screen.getByTestId('review').textContent).toContain('unfinished copy that only you can see stays on the server');
  });

  it('says that cancelling failed when only the server knows how far the upload got', async () => {
    browser.network.failNext(isComplete, 507);
    await startUpload();
    await screen.findByText('Upload paused.');
    browser.network.offline = true;
    await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
    await waitFor(() => expect(screen.getByTestId('review').textContent).toContain('It was not cancelled.'));

    browser.network.offline = false;
    browser.network.failNext(isComplete, 507);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Upload paused.');
    await waitFor(() => expect(screen.getByTestId('review').textContent).not.toContain('It was not cancelled.'));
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
