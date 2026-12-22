import { beforeEach, describe, expect, it } from 'vitest';
import { describeAttention } from '../../src/review/attentionText';
import { Device } from '../sync/support/device';
import { FakeServer } from '../sync/support/fakeServer';

/** Bob is the author of the mark, Alice the owner of the document. */
let alices: Device;
let bobs: Device;
let bobsOther: Device;
let id: string;

beforeEach(async () => {
  const server = new FakeServer();
  const [alice, bob] = [server.addUser('alice'), server.addUser('bob')];
  const documentId = server.addDocument(alice, [[bob, 'reviewer']]);
  alices = await Device.open(server, alice, documentId);
  bobs = await Device.open(server, bob, documentId);
  bobsOther = await Device.open(server, bob, documentId);
  id = await bobs.createNote('Original');
  await syncAll();
});

async function syncAll(): Promise<void> {
  for (const device of [bobs, alices, bobsOther]) await device.sync();
}

/** The first change of Bob that the server did not accept, in words. */
async function described() {
  await bobs.sync();
  const { attention, document, viewer, marks } = await bobs.review();
  const [item] = attention;
  if (!item) throw new Error('Nothing needs attention');
  const number = marks.find((mark) => mark.id === (item.op.parentId ?? item.op.entityId))?.number ?? null;
  return describeAttention(item, number, document, viewer, attention);
}

const consequences = ({ choices }: Awaited<ReturnType<typeof described>>) =>
  Object.fromEntries(choices.map(({ label, consequence }) => [label, consequence]));

describe('describeAttention', () => {
  it('names the author when the text changed, because nobody else can change it', async () => {
    await bobs.edit(id, 'Mine');
    await bobsOther.edit(id, 'Theirs');
    await bobsOther.sync();
    const text = await described();
    expect(text).toMatchObject({
      heading: 'Mark 1, page 1',
      mine: { text: 'Mine', details: 'Yellow' },
      server: { text: 'Theirs', details: 'Yellow, open', changedBy: 'Changed by you on another device' },
    });
    expect(consequences(text)).toEqual({
      'Keep the server version': 'Deletes your version from this device.',
      'Use my version': 'Replaces the comment and color on the server for everyone.',
    });
  });

  it('names both people who could have resolved a discussion', async () => {
    await bobs.edit(id, 'Mine');
    await alices.resolve(id);
    await alices.sync();
    const { server } = await described();
    expect(server).toMatchObject({
      details: 'Yellow, resolved',
      changedBy: 'Changed by you on another device, or by Alice',
    });
  });

  it('does not claim to replace a text when only the status was changed', async () => {
    await bobs.resolve(id);
    await bobsOther.edit(id, 'Theirs');
    await bobsOther.sync();
    const text = await described();
    expect(text.mine).toEqual({ text: null, details: 'Resolved' });
    expect(consequences(text)['Use my version']).toBe('Sets the mark to resolved for everyone. The comment on the server stays.');
  });

  it('says that a mark was not deleted because it changed in the meantime', async () => {
    await bobs.remove(id);
    await bobsOther.edit(id, 'Still needed');
    await bobsOther.sync();
    const text = await described();
    expect(text.explanation).toBe('This mark was changed after you last saw it, so it was not deleted.');
    expect(text.mine).toEqual({ text: null, details: 'Delete the mark' });
    expect(consequences(text)).toEqual({
      'Keep the server version': 'The mark is not deleted.',
      'Use my version': 'Deletes the mark for everyone, with what the server has now.',
    });
  });

  it('describes a reply whose mark was deleted', async () => {
    await bobs.reply(id, 'A late answer');
    await alices.remove(id);
    await alices.sync();
    const text = await described();
    expect(text).toMatchObject({
      heading: 'Reply to a deleted mark',
      mine: { text: 'A late answer', details: '' },
      server: { text: null, details: 'Not on the server', changedBy: null },
    });
    expect(consequences(text)).toEqual({ 'Discard my change': 'Deletes your version from this device for good.' });
  });

  it('says that a refused reply comes back together with its mark', async () => {
    await bobs.edit(id, 'Much better');
    await bobs.reply(id, 'A late answer');
    await alices.remove(id);
    await alices.sync();
    expect(consequences(await described())['Restore as a new mark']).toBe(
      'Adds your version and 1 reply to it as a new mark with its own number. The deleted one stays deleted.',
    );
    const { attention, document, viewer } = await bobs.review();
    const reply = attention.find(({ entityType }) => entityType === 'reply');
    expect(reply && describeAttention(reply, null, document, viewer, attention).explanation).toBe(
      'The mark was deleted before your reply reached the server. If you restore the mark as a new one, this reply comes with it.',
    );
  });

  it('lists the replies that wait for a mark the server did not take', async () => {
    const server = bobs.browser.server;
    server.entityLimit = 1;
    const second = await bobs.createNote('One too many');
    await bobs.reply(second, 'And an answer to it');
    const text = await described();
    expect(text.explanation).toBe('The document already has as many marks and replies as it can hold.');
    expect(text.waitingReplies).toEqual(['And an answer to it']);
    expect(consequences(text)).toEqual({
      'Try again': 'Sends your change to the server once more.',
      'Discard my change': 'Deletes your version and 1 reply to it from this device for good.',
    });
  });
});
