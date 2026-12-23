// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Device } from '../sync/support/device';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';
import { installBrowserFeatures } from './support/browserFeatures';
import { documentText, opening } from './support/engineStandIn';
import { pageNumber, showWorkspace, threads, threadWith } from './support/workspace';

vi.mock('../../src/pdf/engine', () => import('./support/engineStandIn'));
vi.mock('../../src/pdf/PdfPageView', () => import('./support/pageViewStandIn'));

/** Bob looks at the screen; Alice owns the document and works elsewhere. */
let server: FakeServer;
let bob: ServerUser;
let documentId: string;
let alices: Device;
let bobs: Device;
let bobsOther: Device;

beforeEach(async () => {
  installBrowserFeatures();
  documentText.pages = ['One page'];
  server = new FakeServer();
  const alice = server.addUser('alice');
  bob = server.addUser('bob');
  documentId = server.addDocument(alice, [[bob, 'reviewer']]);
  alices = await Device.open(server, alice, documentId);
  bobs = await Device.open(server, bob, documentId);
  bobsOther = await Device.open(server, bob, documentId);
});

afterEach(cleanup);

const button = (name: string) => screen.getByRole('button', { name });
const sync = (...devices: Device[]) =>
  act(async () => {
    for (const device of devices) await device.sync();
  });
const show = () => showWorkspace({ store: bobs.store, documentId });
const attention = () => screen.findByRole('region', { name: 'Changes need attention' });

async function noteBy(device: Device, text: string): Promise<string> {
  const id = await device.createNote(text);
  for (const each of [device, alices, bobs, bobsOther]) await each.sync();
  return id;
}

/** Bob edits his note here after it was changed on his other device. */
async function makeConflict() {
  const id = await noteBy(bobs, 'Original');
  const { user } = await show();
  await user.click(await screen.findByText('Original'));
  await user.click(button('Edit comment'));
  await user.clear(screen.getByLabelText('Comment'));
  await user.keyboard('Written here');
  await bobsOther.edit(id, 'Written elsewhere');
  await sync(bobsOther, bobs);
  return { id, user };
}

describe('forms and live updates', () => {
  it('keeps what is being written and shows the text that arrived meanwhile', async () => {
    const { user } = await makeConflict();
    expect(await screen.findByText(/changed in another place while you were writing/)).toBeDefined();
    expect(screen.getByText('Written elsewhere')).toBeDefined();
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Written here');
    await user.keyboard(' still');
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Written here still');
  });

  it('saves with the revision from when the form was opened, so nothing is replaced unseen', async () => {
    const { user, id } = await makeConflict();
    await user.click(button('Save'));
    await waitFor(async () => expect(await bobs.operations()).toHaveLength(1));
    await sync(bobs);
    expect(server.document(documentId).annotations.get(id)?.body).toBe('Written elsewhere');
    expect(within(await attention()).getByText('Written here')).toBeDefined();
    // "Edit comment" is not offered before the decision, so the focus cannot return to it.
    expect(document.activeElement).toBe(button('Go to mark 1'));
  });

  it('keeps the form of a reply while other replies arrive and the list changes', async () => {
    const id = await noteBy(alices, 'A question');
    const { user } = await show();
    await user.click(await screen.findByText('A question'));
    await user.click(button('Reply'));
    await user.keyboard('My answer');
    await alices.reply(id, 'Another answer');
    await alices.createNote('One more note');
    await sync(alices, bobs);
    expect(await screen.findByText('Another answer')).toBeDefined();
    expect(threads()).toHaveLength(2);
    expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveProperty('value', 'My answer');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Reply' }));
  });

  it('keeps the text of a form whose mark was deleted by somebody else', async () => {
    const id = await noteBy(alices, 'Soon gone');
    const { user } = await show();
    await user.click(await screen.findByText('Soon gone'));
    await user.click(button('Reply'));
    await user.keyboard('A long answer');
    await alices.remove(id);
    await sync(alices, bobs);
    const rest = within(await screen.findByRole('region', { name: 'Unsaved text' }));
    expect(rest.getByText('Mark 1 on page 1 was deleted. Your text was not saved.')).toBeDefined();
    expect(rest.getByLabelText('Your text')).toHaveProperty('value', 'A long answer');
    expect(document.activeElement).toBe(rest.getByLabelText('Your text'));
    await user.click(rest.getByRole('button', { name: 'Discard text' }));
    expect(screen.queryByRole('region', { name: 'Unsaved text' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Comments' }));
  });

  it('keeps the form of a discussion that is resolved elsewhere while the filter hides resolved ones', async () => {
    const id = await noteBy(bobs, 'Is this right?');
    await noteBy(bobs, 'Another one');
    const { user } = await show();
    await user.click(await screen.findByText('Is this right?'));
    await user.click(screen.getByRole('radio', { name: 'Unresolved 2' }));
    await user.click(button('Reply'));
    await user.keyboard('I doubt it');
    await alices.resolve(id, true);
    await sync(alices, bobs);
    expect(await screen.findByText('Resolved')).toBeDefined();
    const field = screen.getByRole('textbox', { name: 'Reply' });
    expect(document.activeElement).toBe(field);
    await user.keyboard(', sorry');
    expect(field).toHaveProperty('value', 'I doubt it, sorry');

    // Nothing holds the thread in the list any more, and the focus goes to the one that is left.
    await user.click(button('Cancel'));
    expect(threads()).toHaveLength(1);
    expect(document.activeElement).toBe(button('Go to mark 2'));
  });

  it('passes the focus on when the thread that has it is deleted by somebody else', async () => {
    const id = await noteBy(alices, 'First');
    await noteBy(alices, 'Second');
    const { user } = await show();
    await user.click(await screen.findByRole('button', { name: 'Go to mark 1' }));
    await alices.remove(id);
    await sync(alices, bobs);
    await waitFor(() => expect(threads()).toHaveLength(1));
    expect(document.activeElement).toBe(button('Go to mark 1'));
    expect(threads()[0]?.textContent).toContain('Second');
  });

  it('leaves the text in the form when it cannot be saved', async () => {
    await noteBy(bobs, 'Original');
    const { user } = await show();
    await user.click(await screen.findByText('Original'));
    await user.click(button('Edit comment'));
    await user.keyboard(' and more');
    server.setRole(documentId, bob, 'viewer');
    const { store } = bobs;
    await act(() => store.scope(documentId).transact(() => store.scope(documentId).patchDocument({ role: 'viewer' })));
    await user.click(button('Save'));
    expect(await screen.findByText('You can read this document but not add or change marks.', { selector: 'form p' })).toBeDefined();
    expect(screen.getByLabelText('Comment')).toHaveProperty('value', 'Original and more');
  });
});

describe('permissions', () => {
  it("offers a reviewer only an answer to somebody else's mark", async () => {
    await noteBy(alices, 'By the owner');
    const { user } = await show();
    const thread = await threadWith('By the owner');
    await user.click(screen.getByText('By the owner'));
    expect(thread.getByRole('button', { name: 'Reply' })).toBeDefined();
    for (const name of ['Edit comment', 'Delete mark', 'Resolve', 'Change color']) {
      expect(thread.queryByRole('button', { name })).toBeNull();
    }
  });

  it('lets the owner delete and resolve, but not rewrite, what a reviewer wrote', async () => {
    await noteBy(bobs, 'By the reviewer');
    const { user } = await showWorkspace({ store: alices.store, documentId });
    const thread = await threadWith('By the reviewer');
    await user.click(screen.getByText('By the reviewer'));
    expect(thread.queryByRole('button', { name: 'Edit comment' })).toBeNull();
    expect(thread.getByRole('button', { name: 'Resolve' })).toBeDefined();
    await user.click(thread.getByRole('button', { name: 'Delete mark' }));
    expect(screen.getByText('This also deletes the comment by Bob. It cannot be undone.')).toBeDefined();
  });

  it('tells a viewer why there are no tools', async () => {
    await noteBy(alices, 'Readable');
    const scope = bobs.store.scope(documentId);
    await scope.transact(() => scope.patchDocument({ role: 'viewer' }));
    const { user } = await show();
    expect(screen.getByText('You can read this document but not add or change marks.')).toBeDefined();
    expect(screen.queryByRole('radiogroup', { name: 'Tool' })).toBeNull();
    await user.click(await screen.findByText('Readable'));
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });
});

describe('changes that need attention', () => {
  async function conflict() {
    const { user, id } = await makeConflict();
    await user.click(button('Save'));
    await waitFor(async () => expect(await bobs.operations()).toHaveLength(1));
    await sync(bobs);
    await attention();
    return { user, id };
  }

  it('shows both versions and keeps the one on the server', async () => {
    const { user, id } = await conflict();
    const region = within(await attention());
    expect(region.getByText('Mark 1, page 1')).toBeDefined();
    expect(region.getByText('Written here')).toBeDefined();
    expect(region.getByText('Written elsewhere')).toBeDefined();
    const keep = region.getByRole('button', { name: 'Keep the server version' });
    expect(document.getElementById(keep.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Deletes your version from this device.',
    );
    await user.click(keep);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Changes need attention' })).toBeNull());
    expect((await bobs.mark(id)).body).toBe('Written elsewhere');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Comments' }));
  });

  it('takes the focus when it is asked for, and not when a later change arrives while somebody writes', async () => {
    const { user } = await conflict();
    const second = await noteBy(bobs, 'Second note');
    await user.click(button('Sign in to synchronize'));
    await user.click(button('Show changes'));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Changes need attention' }));
    await user.click(button('Keep the server version'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Changes need attention' })).toBeNull());

    await user.click(await screen.findByText('Second note'));
    await user.click(button('Reply'));
    await bobs.edit(second, 'Changed here');
    await bobsOther.edit(second, 'Changed elsewhere');
    await sync(bobsOther, bobs);
    await attention();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Reply' }));
  });

  it('sends my version when I choose it', async () => {
    const { user, id } = await conflict();
    await user.click(button('Use my version'));
    await waitFor(async () => expect(await bobs.attention()).toEqual([]));
    await sync(bobs);
    expect(server.document(documentId).annotations.get(id)?.body).toBe('Written here');
  });

  it('leads to the page of a change only from another page', async () => {
    documentText.pages = ['First page', 'Second page'];
    const { user } = await conflict();
    const goToPage = () => screen.queryByRole('button', { name: 'Go to page 1' });
    expect(goToPage()).toBeNull();
    await user.click(button('Next page'));
    await waitFor(() => expect(goToPage()).not.toBeNull());
    await user.click(goToPage()!);
    await waitFor(() => expect(pageNumber()).toBe(1));
    expect(goToPage()).toBeNull();
  });

  it('restores my text as a new mark after the original was deleted', async () => {
    const id = await noteBy(bobs, 'Original');
    await bobs.edit(id, 'Much better');
    await alices.remove(id);
    for (const device of [alices, bobs]) await device.sync();
    const { user } = await show();
    const region = within(await attention());
    expect(region.getByText('This mark was deleted before your change reached the server.')).toBeDefined();
    expect(region.queryByRole('button', { name: 'Use my version' })).toBeNull();
    await user.click(region.getByRole('button', { name: 'Restore as a new mark' }));
    const restored = await threadWith('Much better');
    await waitFor(() => expect(restored.getByRole('button', { name: 'Edit comment' })).toBeDefined());
    await sync(bobs, alices);
    expect((await alices.marks()).map(({ body }) => body)).toEqual(['Much better']);
  });

  it('shows a reply that lost its mark and drops it only on request', async () => {
    const id = await noteBy(alices, 'Soon gone');
    await bobs.reply(id, 'An answer that took a while');
    await alices.remove(id);
    for (const device of [alices, bobs]) await device.sync();
    const { user } = await show();
    const region = within(await attention());
    expect(region.getByText('Reply to a deleted mark')).toBeDefined();
    expect(region.getByText('An answer that took a while')).toBeDefined();
    await user.click(region.getByRole('button', { name: 'Discard my change' }));
    await waitFor(async () => expect(await bobs.operations()).toEqual([]));
  });

  it('does not lead to the changes while the document itself cannot be shown', async () => {
    vi.spyOn(console, 'error').mockReturnValue();
    await bobs.createNote('Written offline');
    const scope = bobs.store.scope(documentId);
    await scope.transact(() => scope.patchDocument({ access: 'revoked' }));
    opening.error = new Error('Worker crashed');
    const shown = show();
    (await screen.findByRole('button', { name: 'Changes need attention' })).click();
    expect(await screen.findByText(/no longer have access/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Show changes' })).toBeNull();

    const tryAgain = await screen.findByRole('button', { name: 'Try again' });
    opening.error = null;
    tryAgain.click();
    await shown;
    expect(await screen.findByRole('button', { name: 'Show changes' })).toBeDefined();
  });

  it('offers changes that can never be sent for export and asks before they are discarded', async () => {
    await bobs.createNote('Written offline');
    const scope = bobs.store.scope(documentId);
    await scope.transact(() => scope.patchDocument({ access: 'revoked' }));
    const { user } = await show();
    const region = within(await attention());
    expect(region.getByText(/1 change made on this device cannot be sent/)).toBeDefined();
    await user.click(region.getByRole('button', { name: 'Discard unsent changes' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(threads()).toHaveLength(0));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Comments' }));
  });
});
