// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../src/app/ErrorBoundary';
import { documentHref } from '../../src/app/routes';
import { StorageError } from '../../src/storage/errors';
import { FakeServer } from '../sync/support/fakeServer';
import { addLocalDocument, openLocalEdition, TestBrowser, user, visit } from './support/openApp';

vi.mock('../../src/review/ReviewWorkspace', () => import('./support/reviewWorkspaceStub'));

afterEach(cleanup);

describe('moving between pages', () => {
  it('puts the focus on the heading of the new page and names the browser tab', async () => {
    await (await TestBrowser.create(new FakeServer())).openApp();
    await screen.findByRole('heading', { level: 1, name: 'Documents' });
    expect(document.title).toBe('Documents - PDF Review Workspace');
    // The first page is announced by the browser itself.
    expect(document.activeElement).toBe(document.body);

    act(() => visit('#/nowhere'));
    expect(document.activeElement).toBe(await screen.findByRole('heading', { name: 'Page not found' }));
    expect(document.title).toBe('Page not found - PDF Review Workspace');

    await user.click(screen.getByRole('link', { name: 'Go to your documents' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Documents'));
  });
});

describe('a file dropped outside the library', () => {
  it('does not replace the application', async () => {
    const browser = await TestBrowser.create(new FakeServer());
    const { id } = await addLocalDocument(browser.local);
    await browser.openApp(documentHref(id));
    const review = await screen.findByTestId('review');
    const dataTransfer = { types: ['Files'], files: [], dropEffect: 'copy' };
    // False means that the browser's own reaction was prevented.
    expect(fireEvent.dragOver(review, { dataTransfer })).toBe(false);
    expect(dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(review, { dataTransfer })).toBe(false);
    expect(fireEvent.drop(review, { dataTransfer: { types: ['text/plain'] } })).toBe(true);
  });
});

describe('the local edition', () => {
  it('has no trace of accounts or sharing', async () => {
    const local = await openLocalEdition();
    await addLocalDocument(local);
    await user.click(await screen.findByRole('button', { name: 'Actions for Site plan' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Rename',
      'Download original',
      'Export review',
      'Remove from this device',
    ]);
    expect(document.body.textContent).not.toMatch(/sign in|shared|account|synchron/i);
    expect(screen.getByRole('link', { name: 'host the application yourself' }).getAttribute('href')).toMatch(/docs\/deployment\.md$/);
  });

  it('does not know invitations', async () => {
    await openLocalEdition('#/invite/abcdef');
    await screen.findByRole('heading', { name: 'Page not found' });
  });

  it('explains a document that is not stored here', async () => {
    await openLocalEdition('#/doc/01a29fe7-64e9-79bd-888f-2abea64d8f5a');
    await screen.findByRole('heading', { name: 'This document is not on this device' });
  });
});

describe('ErrorBoundary', () => {
  function Broken(): never {
    throw new StorageError('closed');
  }

  it('says what is stored and recovers on another page', () => {
    // React reports every error it hands to a boundary.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(
      <ErrorBoundary page="library">
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/storage was closed/);
    expect(screen.getByText(/saved before stays stored on this device/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();

    view.rerender(
      <ErrorBoundary page="other">
        <p>Another page</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('Another page')).toBeTruthy();
  });
});
