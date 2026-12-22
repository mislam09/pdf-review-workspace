// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { documentHref } from '../../src/app/routes';
import { TestBrowser, user, visit } from '../app/support/openApp';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';

vi.mock('../../src/review/ReviewWorkspace', () => import('../app/support/reviewWorkspaceStub'));

let server: FakeServer;
let ana: ServerUser;
let ben: ServerUser;
let documentId: string;
let token: string;

beforeEach(() => {
  server = new FakeServer();
  ana = server.addUser('ana');
  ben = server.addUser('ben');
  documentId = server.addDocument(ana);
  token = server.invitations.create(documentId, 'reviewer').token;
});

const inviteHref = (secret = token) => `#/invite/${secret}`;

async function expectOpened() {
  await waitFor(() => expect(screen.getByTestId('review').dataset.documentId).toBe(documentId));
  expect(location.hash).toBe(documentHref(documentId));
}

describe('InvitationPage', () => {
  it('shows what the invitation is for, and opens the document after accepting', async () => {
    await (await TestBrowser.create(server, ben)).openApp(inviteHref());
    await screen.findByRole('button', { name: 'Accept invitation' });
    const details = screen.getByRole('main').textContent;
    for (const fact of ['Section 4 draft', 'Ana', 'Reviewer', 'Valid until', 'Ben (ben)']) expect(details).toContain(fact);
    expect(server.document(documentId).members.has(ben.id)).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await expectOpened();
    expect(server.document(documentId).members.get(ben.id)).toBe('reviewer');
  });

  it('takes the token out of the address and stores it nowhere', async () => {
    const browser = await TestBrowser.create(server, ben);
    await browser.openApp(inviteHref());
    await screen.findByRole('button', { name: 'Accept invitation' });
    expect(location.hash).toBe('#/invite');
    const rows = await Promise.all(browser.db.tables.map((table) => table.toArray()));
    expect(JSON.stringify([rows, { ...localStorage }, { ...sessionStorage }, history.state])).not.toContain(token);
  });

  it('reads and hides a link that was copied with the end of a sentence', async () => {
    await (await TestBrowser.create(server, ben)).openApp(`${inviteHref()}.`);
    await screen.findByRole('button', { name: 'Accept invitation' });
    expect(location.hash).toBe('#/invite');
  });

  it('survives creating an account', async () => {
    await (await TestBrowser.create(server)).openApp(inviteHref());
    const main = await screen.findByRole('main');
    await user.click(await within(main).findByRole('button', { name: 'Create account' }));
    await user.type(screen.getByLabelText('Username'), 'cleo');
    await user.type(screen.getByLabelText('Display name'), 'Cleo Marsh');
    await user.type(screen.getByLabelText('Password'), 'long enough to pass{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    await expectOpened();
  });

  it('does not use up the invitation of somebody who already has access', async () => {
    await (await TestBrowser.create(server, ana)).openApp(inviteHref());
    await screen.findByText(/^You already have access/);
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).toBeNull();
    expect(server.invitations.list(documentId)[0]?.status).toBe('pending');
    await user.click(screen.getByRole('link', { name: 'Open the document' }));
    await expectOpened();
  });

  it.each<[string, () => string, RegExp]>([
    ['expired', () => (server.invitations.expire(token), token), /has expired/],
    ['revoked', () => (server.invitations.revoke(documentId, server.invitations.list(documentId)[0]!.id), token), /revoked this invitation/],
    ['used', () => (useUp(), token), /already been used/],
    ['invalid', () => 'x'.repeat(43), /is not valid/],
  ])('has its own message for a link that is %s', async (_, prepare, message) => {
    await (await TestBrowser.create(server, ben)).openApp(inviteHref(prepare()));
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  function useUp() {
    const { members } = server.document(documentId);
    const invited = { id: documentId, title: 'Section 4 draft', ownerName: 'Ana', members };
    server.invitations.accept(token, invited, server.addUser('cleo'));
  }

  it('notices when the invitation is revoked between reading and accepting', async () => {
    await (await TestBrowser.create(server, ben)).openApp(inviteHref());
    const accept = await screen.findByRole('button', { name: 'Accept invitation' });
    server.invitations.revoke(documentId, server.invitations.list(documentId)[0]!.id);
    await user.click(accept);
    expect((await screen.findByRole('alert')).textContent).toMatch(/revoked this invitation/);
  });

  it('waits for the connection without losing the invitation', async () => {
    const browser = await TestBrowser.create(server, ben);
    await (await browser.openTab()).services.stop();
    browser.network.offline = true;
    await browser.openApp(inviteHref());
    await screen.findByText(/invitation is still here/);
    browser.network.offline = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Accept invitation' });
  });

  it('asks for the link again after a reload, and accepts a second link in the same tab', async () => {
    await (await TestBrowser.create(server, ben)).openApp('#/invite');
    await screen.findByText(/^Open the invitation link again/);
    act(() => visit(inviteHref()));
    await screen.findByRole('button', { name: 'Accept invitation' });
  });
});
