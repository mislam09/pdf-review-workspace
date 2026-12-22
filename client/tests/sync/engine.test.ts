import { beforeEach, describe, expect, it } from 'vitest';
import { CommandError } from '../../src/storage/commandError';
import { applyChanges, applySnapshot } from '../../src/sync/apply';
import { Device } from './support/device';
import { isPull, isPush, isSnapshot } from './support/fakeBrowser';
import { FakeServer, type ServerUser } from './support/fakeServer';
import { KillSwitch } from './support/killSwitch';

let server: FakeServer;
let alice: ServerUser;
let bob: ServerUser;
let documentId: string;
let a: Device;
let b: Device;

beforeEach(async () => {
  server = new FakeServer();
  alice = server.addUser('alice');
  bob = server.addUser('bob');
  documentId = server.addDocument(alice, [[bob, 'reviewer']]);
  a = await Device.open(server, alice, documentId);
  b = await Device.open(server, bob, documentId);
});

async function expectConverged(...devices: Device[]): Promise<void> {
  const state = server.state(documentId);
  for (const device of devices) {
    expect(await device.canonical()).toEqual(state);
    expect((await device.review()).document.cursor).toBe(server.document(documentId).latestSequence);
  }
}

const texts = async (device: Device): Promise<string[]> => (await device.marks()).map((mark) => mark.body);

describe('exchanging changes', () => {
  it('sends local marks and receives those of others', async () => {
    const first = await a.createNote('from alice');
    await b.createNote('from bob');
    await a.reply(first, 'and a reply');
    expect((await a.mark(first)).pending).toBe(true);

    await a.sync();
    await b.sync();
    await a.sync();

    await expectConverged(a, b);
    expect((await texts(a)).sort()).toEqual(['from alice', 'from bob']);
    expect((await b.mark(first)).replies).toMatchObject([{ body: 'and a reply', isMine: false, pending: false }]);
    expect(await a.operations()).toEqual([]);
    expect(a.engine.state).toEqual({ phase: 'idle', connected: true, failure: null, nextRetryAt: null });
  });

  it('works through a long outbox and a long change feed in pages', async () => {
    for (let index = 0; index < 230; index += 1) await a.createNote(`note ${index}`);
    await a.sync();
    expect(a.browser.requests.filter(isPush).map((request) => (request.body as { operations: unknown[] }).operations.length)).toEqual([100, 100, 30]);
    await b.sync();
    expect(b.browser.count(isPull)).toBe(2);
    await expectConverged(a, b);
  });

  it('keeps the numbers of marks that were made offline', async () => {
    const offline = Array.from({ length: 20 }, (_, index) => `note ${index}`);
    for (const body of offline) await a.createNote(body);
    expect(await texts(a)).toEqual(offline);
    await a.sync();
    expect(await texts(a)).toEqual(offline);
    await b.sync();
    expect(await texts(b)).toEqual(offline);
  });

  it('keeps edits made while an operation is on its way', async () => {
    const mark = await a.createNote('one');
    const push = a.browser.holdNext(isPush);
    a.engine.trigger();
    await push.waiting;
    await a.edit(mark, 'two');
    await a.resolve(mark);
    await a.edit(mark, 'three');
    expect((await a.operations()).map(({ type, state }) => [type, state])).toEqual([
      ['annotation.create', 'sent'],
      ['annotation.update', 'queued'],
      ['annotation.setResolved', 'queued'],
    ]);
    push.release();
    await a.engine.settled();

    expect(server.state(documentId).annotations).toMatchObject([{ body: 'three', resolved: true, revision: 3 }]);
    await expectConverged(a);
  });

  it('shows an accepted change until the pull brings it back', async () => {
    const mark = await a.createNote('kept visible');
    a.browser.failNext(isPull, 503);
    await a.sync();
    expect(await a.operations()).toMatchObject([{ state: 'acked', ackSequence: 1, ackRevision: 1 }]);
    expect(await a.mark(mark)).toMatchObject({ body: 'kept visible', pending: false });
  });
});

describe('create, edit and delete in every state of the outbox', () => {
  it('sends nothing for a mark that was created and deleted offline', async () => {
    const mark = await a.createNote('gone');
    await a.edit(mark, 'still gone');
    await a.resolve(mark);
    await a.reply(mark, 'gone as well');
    await a.remove(mark);
    expect(await a.operations()).toEqual([]);
    await a.sync();
    expect(server.document(documentId).latestSequence).toBe(0);
  });

  it.each([
    ['before the request arrives', 'before'],
    ['before the response arrives', 'after'],
  ] as const)('deletes a mark whose creation is on its way, %s', async (_name, when) => {
    const mark = await a.createNote('short-lived');
    const push = a.browser.holdNext(isPush, when);
    a.engine.trigger();
    await push.waiting;
    await a.edit(mark, 'edited');
    await a.remove(mark);
    expect((await a.operations()).map(({ type }) => type)).toEqual(['annotation.create', 'annotation.delete']);
    expect(await a.marks()).toEqual([]);
    push.release();
    await a.engine.settled();

    expect(server.state(documentId).annotations).toEqual([]);
    expect(server.document(documentId).annotations.get(mark)).toMatchObject({ deleted: true, revision: 2, body: '' });
    await b.sync();
    await expectConverged(a, b);
  });

  it('deletes a mark after its creation was acknowledged but not pulled', async () => {
    const mark = await a.createNote('short-lived');
    a.browser.failNext(isPull, 503);
    await a.sync();
    await a.edit(mark, 'edited');
    await a.remove(mark);
    expect((await a.operations()).map(({ type, baseRevision }) => [type, baseRevision])).toEqual([
      ['annotation.create', 0],
      ['annotation.delete', 1],
    ]);
    await a.sync();
    expect(server.state(documentId).annotations).toEqual([]);
    await expectConverged(a);
  });

  it('handles the same sequence for replies', async () => {
    const mark = await a.createNote('thread');
    const reply = await a.reply(mark, 'one');
    await a.commands.updateReply(documentId, reply, 'two', 0);
    await a.sync();
    expect(server.state(documentId).replies).toMatchObject([{ body: 'two', revision: 1 }]);

    await a.commands.updateReply(documentId, reply, 'three', 1);
    await a.commands.deleteReply(documentId, reply, 1);
    expect((await a.operations()).map(({ type }) => type)).toEqual(['reply.delete']);
    await a.sync();
    expect(server.state(documentId).replies).toEqual([]);
    await expectConverged(a);
  });
});

describe('concurrent edits', () => {
  let mark: string;

  beforeEach(async () => {
    mark = await a.createNote('original');
    await a.sync();
  });

  it('reports a conflict and keeps both versions', async () => {
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    await laptop.sync();
    await a.edit(mark, 'from the desktop');
    await a.sync();

    expect(await texts(a)).toEqual(['from the laptop']);
    expect(await a.attention()).toMatchObject([
      {
        kind: 'conflict',
        mine: { body: 'from the desktop' },
        remote: { body: 'from the laptop', revision: 2 },
        dependents: [],
        pageIndex: 0,
        options: { keepServer: true, reapply: true, restoreAsNew: false, retry: false, discard: false },
      },
    ]);
  });

  it('does not overwrite an edit whose revision equals the one predicted for the own edit', async () => {
    // Desktop resolves (would become revision 2) and edits the text behind it. The laptop's
    // edit gets revision 2 first. Taking that number for our own would hide the laptop's text.
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    const push = a.browser.holdNext(isPush);
    await a.resolve(mark);
    a.engine.trigger();
    await push.waiting;
    await a.edit(mark, 'from the desktop');
    await laptop.sync();
    push.release();
    await a.engine.settled();

    expect(server.state(documentId).annotations).toMatchObject([{ body: 'from the laptop', revision: 2, resolved: false }]);
    const [item] = await a.attention();
    expect(item).toMatchObject({ op: { type: 'annotation.setResolved' }, mine: { body: 'from the desktop', resolved: true } });
    expect(item?.dependents).toMatchObject([{ type: 'annotation.update', state: 'queued' }]);
  });

  it('notices that the text changed while the edit form was open', async () => {
    const { revision } = await a.mark(mark);
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    await laptop.sync();
    await a.sync();
    expect(await texts(a)).toEqual(['from the laptop']);

    await a.commands.updateMark(documentId, mark, { body: 'typed over the old text' }, revision);
    await a.sync();
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'from the laptop' }]);
    expect(await a.attention()).toMatchObject([{ kind: 'conflict', mine: { body: 'typed over the old text' } }]);
  });

  describe('while an unsent edit covers a newer version', () => {
    let openedOn: number;

    beforeEach(async () => {
      const laptop = await Device.open(server, alice, documentId);
      await laptop.edit(mark, 'from the laptop');
      await laptop.sync();
      await a.edit(mark, 'from the desktop');
      // The other version arrives, but only the own text is on screen.
      await applyChanges(a.store.scope(documentId), await a.api.getChanges(documentId, 1, 200));
      expect(await a.mark(mark)).toMatchObject({ body: 'from the desktop', pending: true });
      openedOn = (await a.mark(mark)).revision;
    });

    const saveForm = async (): Promise<void> => {
      await a.commands.updateMark(documentId, mark, { body: 'typed without knowing' }, openedOn);
      await a.sync();
      expect(server.state(documentId).annotations).toMatchObject([{ body: 'from the laptop' }]);
      expect(await a.attention()).toMatchObject([
        { kind: 'conflict', mine: { body: 'typed without knowing' }, remote: { body: 'from the laptop' } },
      ]);
    };

    it('an edit form opened then does not overwrite it after the edit is discarded', async () => {
      await a.commands.discardUnsynchronized(documentId);
      await saveForm();
    });

    it('nor after the conflict is settled in favour of the server', async () => {
      await a.sync();
      await a.commands.resolveConflict(documentId, (await a.attention())[0]!.op.opId, 'keep', 2);
      await saveForm();
    });

    it('nor when it is saved before the edit is sent', saveForm);
  });

  it('accepts further edits of an own change whose receipt was lost before a snapshot', async () => {
    a.browser.dropNextResponse(isPush);
    await a.edit(mark, 'arrived unnoticed');
    await a.sync();
    await applySnapshot(a.store.scope(documentId), await a.api.getSnapshot(documentId));
    await a.edit(mark, 'edited further');
    await a.sync();
    expect(await a.attention()).toEqual([]);
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'edited further', revision: 3 }]);
    await expectConverged(a);
  });

  it('does not mistake own changes for somebody else\'s while the edit form is open', async () => {
    const { revision } = await a.mark(mark);
    await a.resolve(mark);
    await a.sync();
    await a.commands.updateMark(documentId, mark, { body: 'edited' }, revision);
    await a.sync();
    expect(await a.attention()).toEqual([]);
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'edited', resolved: true, revision: 3 }]);
  });

  it('lets unrelated operations continue behind a conflict', async () => {
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    await laptop.sync();
    await a.edit(mark, 'from the desktop');
    await a.createNote('independent');
    await a.reply(mark, 'also independent');
    await a.sync();
    expect((await texts(a)).sort()).toEqual(['from the laptop', 'independent']);
    expect((await a.mark(mark)).replies).toHaveLength(1);
    expect((await a.operations()).map(({ state }) => state)).toEqual(['conflict']);
  });

  it('asks to settle the conflict before the mark is edited again', async () => {
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    await laptop.sync();
    await a.edit(mark, 'from the desktop');
    await a.sync();
    expect(await a.mark(mark)).toMatchObject({ needsAttention: true, permissions: { edit: false, delete: false, resolve: false, reply: true } });
    await expect(a.edit(mark, 'third version')).rejects.toMatchObject({ code: 'needs_attention' });
  });

  describe('settling a conflict', () => {
    let opId: string;
    let laptop: Device;

    beforeEach(async () => {
      laptop = await Device.open(server, alice, documentId);
      await laptop.edit(mark, 'from the laptop');
      await laptop.sync();
      const push = a.browser.holdNext(isPush);
      await a.edit(mark, 'from the desktop');
      a.engine.trigger();
      await push.waiting;
      await a.resolve(mark);
      push.release();
      await a.engine.settled();
      opId = (await a.attention())[0]!.op.opId;
    });

    it('keeps the server version and drops the dependent edits', async () => {
      await a.commands.resolveConflict(documentId, opId, 'keep', 2);
      expect(await a.operations()).toEqual([]);
      await a.sync();
      expect(server.document(documentId).latestSequence).toBe(2);
      expect(await a.mark(mark)).toMatchObject({ body: 'from the laptop', resolved: false, needsAttention: false });
    });

    it('sends the own version with all later edits on top of the server version', async () => {
      await a.commands.resolveConflict(documentId, opId, 'reapply', 2);
      expect(await a.mark(mark)).toMatchObject({ body: 'from the desktop', resolved: true, pending: true });
      expect((await a.operations()).every((operation) => operation.opId !== opId)).toBe(true);
      await a.sync();
      expect(server.state(documentId).annotations).toMatchObject([{ body: 'from the desktop', resolved: true, revision: 4 }]);
      await expectConverged(a);
    });

    it('asks again if the server version changed after it was shown', async () => {
      await laptop.edit(mark, 'changed once more');
      await laptop.sync();
      await a.sync();
      expect((await a.attention())[0]?.remote).toMatchObject({ body: 'changed once more', revision: 3 });
      await expect(a.commands.resolveConflict(documentId, opId, 'reapply', 2)).rejects.toMatchObject({ code: 'changed_again' });
      await a.commands.resolveConflict(documentId, opId, 'reapply', 3);
      await a.sync();
      expect(server.state(documentId).annotations).toMatchObject([{ body: 'from the desktop' }]);
    });

    it('conflicts again if the server version changes after the decision', async () => {
      await a.commands.resolveConflict(documentId, opId, 'reapply', 2);
      await laptop.edit(mark, 'changed once more');
      await laptop.sync();
      await a.sync();
      expect(server.state(documentId).annotations).toMatchObject([{ body: 'changed once more' }]);
      expect(await a.attention()).toMatchObject([{ kind: 'conflict', mine: { body: 'from the desktop', resolved: true } }]);
    });

    it('does not let an older open form overwrite the version that was just decided on', async () => {
      // A second mark, because the one above has been pulled already.
      const other = await a.createNote('original');
      await a.commands.resolveConflict(documentId, opId, 'keep', 2);
      await a.sync();
      const { revision } = await a.mark(other);
      await laptop.sync();
      await laptop.edit(other, 'from the laptop');
      await laptop.sync();
      await a.resolve(other);
      // The refusal arrives with the laptop's version, but the change feed does not.
      a.browser.failNext(isPull, 503);
      await a.sync();
      const [item] = await a.attention();
      await a.commands.resolveConflict(documentId, item!.op.opId, 'reapply', 2);
      expect(await a.mark(other)).toMatchObject({ body: 'from the laptop', resolved: true, revision: 2 });

      await a.commands.updateMark(documentId, other, { body: 'typed into the old form' }, revision);
      await a.sync();
      expect(server.document(documentId).annotations.get(other)).toMatchObject({ body: 'from the laptop', resolved: true });
      expect(await a.attention()).toMatchObject([{ kind: 'conflict', mine: { body: 'typed into the old form' }, remote: { body: 'from the laptop' } }]);
      await expectConverged(a);
    });

    it.each(['keep', 'reapply'] as const)('shows the decided version at once after %s, although an own change is not pulled yet', async (choice) => {
      const other = await a.createNote('original');
      await a.commands.resolveConflict(documentId, opId, 'keep', 2);
      await a.sync();
      await a.edit(other, 'mine, accepted');
      // The own change arrives, but does not come back, and the laptop replaces it.
      a.browser.intercept = (request, forward) => (isPull(request) ? new Response('', { status: 503 }) : forward());
      await a.sync();
      await laptop.sync();
      await laptop.edit(other, 'from the laptop');
      await laptop.sync();
      await a.resolve(other);
      await a.sync();
      const [item] = await a.attention();
      await a.commands.resolveConflict(documentId, item!.op.opId, choice, 3);
      expect(await a.mark(other)).toMatchObject({ body: 'from the laptop', resolved: choice === 'reapply', revision: 3 });

      // The feed catches up with the version before it first.
      const { cursor } = (await a.review()).document;
      const { changes, latestSequence } = server.document(documentId);
      const next = changes.filter((change) => change.sequence === cursor + 1);
      expect(next).toMatchObject([{ annotation: { id: other, body: 'mine, accepted', revision: 2 } }]);
      await applyChanges(a.store.scope(documentId), { changes: next, latestSequence, hasMore: true });
      expect(await a.mark(other)).toMatchObject({ body: 'from the laptop', revision: 3 });

      // An edit of the version on screen is not a conflict.
      await a.edit(other, 'mine again');
      a.browser.intercept = null;
      await a.sync();
      expect(await a.attention()).toEqual([]);
      expect(server.document(documentId).annotations.get(other)).toMatchObject({ body: 'mine again', resolved: choice === 'reapply' });
      await expectConverged(a);
    });

    it('can be settled only once', async () => {
      await a.commands.resolveConflict(documentId, opId, 'keep', 2);
      await expect(a.commands.resolveConflict(documentId, opId, 'reapply', 2)).rejects.toBeInstanceOf(CommandError);
    });
  });
});

describe('deleting against editing', () => {
  let mark: string;

  beforeEach(async () => {
    mark = await b.createNote('text by bob');
    await b.reply(mark, 'bob again');
    await b.sync();
    await a.sync();
  });

  it('does not bring a mark back that was deleted while it was edited offline', async () => {
    await b.edit(mark, 'edited offline');
    await a.remove(mark);
    await a.sync();
    await b.sync();

    expect(server.state(documentId)).toEqual({ annotations: [], replies: [] });
    expect(await b.marks()).toEqual([]);
    expect(await b.attention()).toMatchObject([
      {
        kind: 'conflict',
        mine: { body: 'edited offline' },
        remote: { deleted: true },
        options: { keepServer: false, reapply: false, restoreAsNew: true, discard: true },
      },
    ]);
    await expectConverged(a, b);
  });

  it('restores the edited mark as a new one, with the geometry of the deleted one', async () => {
    await b.edit(mark, 'edited offline');
    await b.reply(mark, 'reply written offline');
    await a.remove(mark);
    await a.sync();
    await b.sync();
    expect((await b.attention()).map(({ entityType, op }) => [entityType, op.code])).toEqual([
      ['annotation', 'entity_deleted'],
      ['reply', 'parent_deleted'],
    ]);

    const opId = (await b.attention())[0]!.op.opId;
    const restored = await b.commands.resolveConflict(documentId, opId, 'restoreAsNew', null);
    expect(restored).not.toBe(mark);
    await b.sync();
    await a.sync();
    expect(await b.attention()).toEqual([]);
    expect(await a.marks()).toMatchObject([
      { id: restored, body: 'edited offline', geometry: { point: [100, 200] }, replies: [{ body: 'reply written offline' }] },
    ]);
    await expectConverged(a, b);
  });

  it('discards the edit of a deleted mark on request', async () => {
    await b.edit(mark, 'edited offline');
    await a.remove(mark);
    await a.sync();
    await b.sync();
    await b.commands.discardRefused(documentId, (await b.attention())[0]!.op.opId);
    expect([await b.operations(), await b.attention(), await b.marks()]).toEqual([[], [], []]);
  });

  it('does not delete a mark that was edited after the deletion was decided', async () => {
    await a.remove(mark);
    await b.edit(mark, 'edited in time');
    await b.sync();
    await a.sync();
    expect(await a.mark(mark)).toMatchObject({ body: 'edited in time', needsAttention: true });
    const [item] = await a.attention();
    expect(item).toMatchObject({ kind: 'conflict', mine: null, remote: { body: 'edited in time' }, options: { keepServer: true, reapply: true } });

    await a.commands.resolveConflict(documentId, item!.op.opId, 'reapply', 2);
    await a.sync();
    expect(server.state(documentId).annotations).toEqual([]);
    await expectConverged(a);
  });

  it('needs no decision when both sides deleted the mark', async () => {
    await a.remove(mark);
    await b.remove(mark);
    await a.sync();
    await b.sync();
    expect(await b.attention()).toEqual([]);
    expect(await b.operations()).toEqual([]);
    await expectConverged(a, b);
  });

  it('keeps the text of a reply to a mark that is gone', async () => {
    await b.reply(mark, 'too late');
    await a.remove(mark);
    await a.sync();
    await b.sync();
    expect(await b.attention()).toMatchObject([
      { kind: 'rejected', entityType: 'reply', mine: { body: 'too late' }, options: { discard: true, retry: false, restoreAsNew: false } },
    ]);
  });
});

describe('rejected operations', () => {
  it('keeps a creation with its replies until there is room for it again', async () => {
    server.entityLimit = 0;
    const mark = await a.createNote('one too many');
    await a.reply(mark, 'with a reply');
    await a.sync();
    const [item] = await a.attention();
    expect(item).toMatchObject({ kind: 'rejected', mine: { body: 'one too many' }, remote: null, options: { retry: true, discard: true } });
    expect(item?.dependents).toMatchObject([{ type: 'reply.create' }]);
    expect(await a.marks()).toEqual([]);

    server.entityLimit = 100;
    await a.commands.retryRejected(documentId, item!.op.opId);
    await a.sync();
    expect(await a.marks()).toMatchObject([{ id: mark, body: 'one too many', replies: [{ body: 'with a reply' }] }]);
    await expectConverged(a);
  });

  it('discards a refused creation together with its replies', async () => {
    server.entityLimit = 0;
    const mark = await a.createNote('one too many');
    await a.reply(mark, 'with a reply');
    await a.sync();
    await a.commands.discardRefused(documentId, (await a.attention())[0]!.op.opId);
    expect(await a.operations()).toEqual([]);
  });

  it('isolates an operation that makes the server refuse the whole batch', async () => {
    await a.createNote('good');
    await a.createNote('poison');
    await a.createNote('also good');
    a.browser.intercept = (request, forward) =>
      isPush(request) && JSON.stringify(request.body).includes('poison') ? new Response('', { status: 413 }) : forward();
    await a.sync();
    expect((await texts(a)).sort()).toEqual(['also good', 'good']);
    expect(await a.attention()).toMatchObject([{ kind: 'rejected', mine: { body: 'poison' }, op: { code: 'invalid_payload' } }]);
  });

  it('does not fall back to single operations for everything behind a refused one', async () => {
    for (let index = 0; index < 350; index += 1) await a.createNote(index === 42 ? 'poison' : `note ${index}`);
    a.browser.intercept = (request, forward) =>
      isPush(request) && JSON.stringify(request.body).includes('poison') ? new Response('', { status: 400 }) : forward();
    await a.sync();
    expect(server.state(documentId).annotations).toHaveLength(349);
    expect(await a.attention()).toHaveLength(1);
    expect(a.browser.count(isPush)).toBeLessThan(25);
  });
});

describe('lost, late and repeated responses', () => {
  it('has exactly one effect when the response is lost and the application restarts', async () => {
    const mark = await a.createNote('exactly once');
    a.browser.dropNextResponse(isPush);
    await a.sync();
    expect(await a.operations()).toMatchObject([{ state: 'sent' }]);
    expect(server.document(documentId).latestSequence).toBe(1);

    await a.restart();
    await a.sync();
    const pushes = a.browser.requests.filter(isPush);
    expect(pushes[1]?.body).toEqual(pushes[0]?.body);
    expect(server.document(documentId).changes).toHaveLength(1);
    expect(await a.marks()).toMatchObject([{ id: mark, body: 'exactly once', pending: false }]);
    await expectConverged(a);
  });

  it.each(['change feed', 'snapshot'])('has exactly one effect wherever the tab is closed while it follows the %s', async (source) => {
    const contested = await a.createNote('original');
    await a.sync();
    await b.sync();
    for (let steps = 1; ; steps += 1) {
      const mine = await a.createNote(`mine ${steps}`);
      await a.reply(mine, `reply ${steps}`);
      await a.edit(contested, `edit ${steps}`);
      await b.createNote(`theirs ${steps}`);
      await b.sync();
      if (source === 'snapshot') server.prunedBefore = server.document(documentId).latestSequence;

      const life = new KillSwitch();
      const tab = a.secondTab({ db: await life.openDb(a.db.name), fetch: life.wrapFetch(a.browser.fetch) });
      life.killAfter(steps);
      await tab.sync();
      if (!life.dead) {
        expect(steps).toBeGreaterThan(40);
        break;
      }
      await a.sync();
      expect(await a.operations()).toEqual([]);
      await expectConverged(a);
      const { annotations, replies } = server.state(documentId);
      expect(annotations.find((annotation) => annotation.id === contested)?.body).toBe(`edit ${steps}`);
      expect([annotations.length, replies.length]).toEqual([1 + 2 * steps, steps]);
      await b.sync();
    }
  });

  it('recognises its own change in the feed when the receipt never arrives', async () => {
    const mark = await a.createNote('one');
    a.browser.dropNextResponse(isPush);
    await a.sync();
    await a.edit(mark, 'two');
    // Only pulling works for now, so the change arrives before the operation can be repeated.
    a.browser.intercept = (request, forward) => (isPush(request) ? new Response('', { status: 503 }) : forward());
    const changes = await a.api.getChanges(documentId, 0, 200);
    await applyChanges(a.store.scope(documentId), changes);
    expect(await a.operations()).toMatchObject([{ type: 'annotation.update', state: 'queued', baseRevision: 1 }]);

    a.browser.intercept = null;
    await a.sync();
    expect(server.state(documentId).annotations).toMatchObject([{ body: 'two', revision: 2 }]);
    await expectConverged(a);
  });

  it('does not skip an earlier change of somebody else when its own receipt comes first', async () => {
    const push = a.browser.holdNext(isPush);
    const mine = await a.createNote('from alice');
    a.engine.trigger();
    await push.waiting;
    const theirs = await b.createNote('from bob');
    await b.sync();
    const pull = a.browser.holdNext(isPull);
    push.release();
    await pull.waiting;

    // The receipt says sequence 2 while sequence 1 is still unknown here.
    expect(await a.operations()).toMatchObject([{ state: 'acked', ackSequence: 2 }]);
    expect((await a.review()).document.cursor).toBe(0);
    pull.release();
    await a.engine.settled();
    expect((await a.marks()).map((mark) => mark.id).sort()).toEqual([mine, theirs].sort());
    await expectConverged(a);
  });

  it('applies repeated changes only once', async () => {
    await b.createNote('one');
    await b.createNote('two');
    await b.sync();
    const changes = await a.api.getChanges(documentId, 0, 200);
    const scope = a.store.scope(documentId);
    expect(await applyChanges(scope, changes)).toEqual({ cursor: 2, behind: false, gap: false });
    const before = await a.canonical();
    expect(await applyChanges(scope, changes)).toEqual({ cursor: 2, behind: false, gap: false });
    expect(await a.canonical()).toEqual(before);
  });

  it('applies the run before a gap and rebuilds the rest from a snapshot', async () => {
    const mark = await a.createNote('mine');
    await a.sync();
    for (const body of ['one', 'two', 'three']) await b.createNote(body);
    await b.sync();
    server.prunedBefore = 3;
    await a.edit(mark, 'mine, edited offline');
    a.browser.intercept = (request, forward) => (isPush(request) && server.prunedBefore === 3 ? new Response('', { status: 503 }) : forward());
    await a.sync();
    expect((await a.review()).document.cursor).toBe(1);

    a.browser.intercept = null;
    await a.sync();
    expect(a.browser.count(isSnapshot)).toBe(2);
    expect(await a.operations()).toEqual([]);
    await expectConverged(a);
    expect(await texts(a)).toContain('mine, edited offline');
  });

  it('keeps every unfinished operation when it starts from a snapshot', async () => {
    const [contested, plain] = [await a.createNote('contested'), await a.createNote('plain')];
    await a.sync();
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(contested, 'from the laptop');
    await laptop.sync();
    await a.edit(contested, 'from the desktop');
    await a.sync();
    a.browser.dropNextResponse(isPush);
    await a.edit(plain, 'outcome unknown');
    await a.sync();
    await a.resolve(plain);
    expect((await a.operations()).map(({ state }) => state)).toEqual(['conflict', 'sent', 'queued']);

    await laptop.edit(contested, 'from the laptop again');
    await laptop.sync();
    const before = await a.operations();
    await applySnapshot(a.store.scope(documentId), await a.api.getSnapshot(documentId));
    const after = await a.operations();
    expect(after.map(({ opId, state, payload }) => [opId, state, payload])).toEqual(before.map(({ opId, state, payload }) => [opId, state, payload]));
    expect(after[0]?.remote).toMatchObject({ body: 'from the laptop again', revision: 3 });
    expect(await a.mark(plain)).toMatchObject({ body: 'outcome unknown', resolved: true });

    await a.sync();
    expect((await a.operations()).map(({ state }) => state)).toEqual(['conflict']);
    await expectConverged(a);
  });

  it('does not put an own change over a newer version when its receipt arrives after the snapshot', async () => {
    const mark = await a.createNote('original');
    await a.sync();
    a.browser.dropNextResponse(isPush);
    await a.edit(mark, 'from the desktop');
    await a.sync();
    const laptop = await Device.open(server, alice, documentId);
    await laptop.edit(mark, 'from the laptop');
    await laptop.sync();
    await applySnapshot(a.store.scope(documentId), await a.api.getSnapshot(documentId));

    // The snapshot already contains the change, so no later pull will bring it.
    a.browser.intercept = (request, forward) => (isPull(request) ? new Response('', { status: 503 }) : forward());
    await a.sync();
    expect(await a.operations()).toEqual([]);
    expect(await a.mark(mark)).toMatchObject({ body: 'from the laptop', revision: 3, pending: false });
  });

  it('starts from a snapshot when the server is behind, and sends lost operations again', async () => {
    const kept = await a.createNote('in the backup');
    await a.sync();
    const lost = await a.createNote('not in the backup');
    a.browser.failNext(isPull, 503);
    await a.sync();
    expect(await a.operations()).toMatchObject([{ state: 'acked' }]);
    await a.store.scope(documentId).transact(() => a.store.scope(documentId).patchDocument({ cursor: 5 }));
    server.rewind(documentId, 1);
    await a.sync();
    expect(server.state(documentId).annotations.map((annotation) => annotation.id).sort()).toEqual([kept, lost].sort());
    await expectConverged(a);
  });
});

describe('errors', () => {
  const failures: [string, number, Record<string, string>, string, number][] = [
    ['503', 503, {}, 'server', 1000],
    ['500', 500, {}, 'server', 1000],
    ['429 with Retry-After', 429, { 'Retry-After': '7' }, 'busy', 7000],
  ];

  it.each(failures)('waits and tries again after %s', async (_name, status, headers, kind, delay) => {
    await a.createNote('patience');
    a.browser.failNext(isPush, status, headers);
    a.engine.trigger();
    await a.engine.settled();
    expect(a.engine.state).toMatchObject({ phase: 'waiting', connected: false, failure: { kind }, nextRetryAt: a.clock.now() + delay });

    a.engine.trigger();
    await a.engine.settled();
    expect(a.browser.count(isPush)).toBe(1);

    a.clock.advance(delay);
    await a.engine.settled();
    expect(a.engine.state).toMatchObject({ phase: 'idle', connected: true, failure: null, nextRetryAt: null });
    await expectConverged(a);
  });

  it('backs off further with every failure, up to a minute, with jitter', async () => {
    a.browser.offline = true;
    a.clock.chance = 0.999999;
    const delays: number[] = [];
    a.engine.trigger();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await a.engine.settled();
      expect(a.engine.state).toMatchObject({ phase: 'waiting', failure: { kind: 'network' } });
      const [delay] = a.clock.pendingDelays;
      delays.push(delay!);
      a.clock.advance(delay!);
    }
    await a.engine.settled();
    expect(delays).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);

    a.browser.offline = false;
    a.engine.retryNow();
    await a.engine.settled();
    expect(a.engine.state.phase).toBe('idle');
    expect(a.clock.pendingDelays).toEqual([]);
  });

  it('respects the wait a busy server asks for, within reason', async () => {
    const waitAfter = async (retryAfter: string): Promise<number> => {
      a.browser.failNext(isPull, 429, { 'Retry-After': retryAfter });
      await a.sync();
      expect(a.engine.state).toMatchObject({ phase: 'waiting', failure: { kind: 'busy' } });
      return a.clock.pendingDelays[0]!;
    };
    expect(await waitAfter('90')).toBe(90_000);
    // Browsers fire timers beyond 24 days immediately.
    expect(await waitAfter('9999999')).toBe(3_600_000);
  });

  it('asks again for a title or role that changes while it is asking', async () => {
    const answer = a.browser.holdNext((request) => request.path === `documents/${documentId}`, 'after');
    a.engine.trigger({ refreshDocument: true });
    await answer.waiting;
    server.document(documentId).title = 'Changed in between';
    a.engine.trigger({ refreshDocument: true });
    answer.release();
    await a.engine.settled();
    expect((await a.review()).document.title).toBe('Changed in between');
  });

  it('asks for the title or role again when the first attempt fails', async () => {
    server.document(documentId).title = 'New title';
    a.browser.failNext((request) => request.path === `documents/${documentId}`, 503);
    a.engine.trigger({ refreshDocument: true });
    await a.engine.settled();
    await a.sync();
    expect((await a.review()).document.title).toBe('New title');
  });

  it('stops when the session ends and continues after signing in again', async () => {
    await a.createNote('waiting for a session');
    a.browser.userId = null;
    await a.sync();
    expect(a.engine.state).toMatchObject({ phase: 'halted', failure: { kind: 'signin' }, nextRetryAt: null });
    a.engine.trigger();
    await a.engine.settled();
    expect(a.browser.count(isPush)).toBeLessThanOrEqual(1);
    expect((await a.review()).counts.unsent).toBe(1);

    a.browser.userId = alice.id;
    await a.sync();
    await expectConverged(a);
    expect(await texts(a)).toEqual(['waiting for a session']);
  });

  it('keeps drafts and continues reading when the role is reduced to viewer', async () => {
    const mark = await a.createNote('by alice');
    await a.sync();
    await b.createNote('by bob');
    server.setRole(documentId, bob, 'viewer');
    await b.sync();
    expect(b.engine.state).toMatchObject({ phase: 'idle', failure: null });
    expect((await b.review()).document.role).toBe('viewer');
    expect((await b.review()).counts.unsent).toBe(1);
    expect(await b.mark(mark)).toMatchObject({ body: 'by alice', permissions: { edit: false, reply: false } });
    await expect(b.createNote('more')).rejects.toMatchObject({ code: 'read_only' });

    const pushes = b.browser.count(isPush);
    await b.sync();
    expect(b.browser.count(isPush)).toBe(pushes);

    server.setRole(documentId, bob, 'reviewer');
    b.engine.trigger({ refreshDocument: true });
    await b.engine.settled();
    await expectConverged(b);
    expect(server.state(documentId).annotations).toHaveLength(2);
  });

  it('keeps the copy and the drafts when access is revoked', async () => {
    await b.createNote('not sent in time');
    server.setRole(documentId, bob, null);
    await b.sync();
    expect(b.engine.state).toMatchObject({ phase: 'halted', failure: { kind: 'revoked' } });
    const review = await b.review();
    expect(review.document.access).toBe('revoked');
    expect(review.marks).toMatchObject([{ body: 'not sent in time', permissions: { edit: false } }]);
    expect((await b.store.readFileBytes(documentId)).length).toBeGreaterThan(0);
    await expect(b.createNote('more')).rejects.toMatchObject({ code: 'revoked' });
  });

  it('writes nothing after it was stopped', async () => {
    await b.createNote('from bob');
    await b.sync();
    const pull = a.browser.holdNext(isPull, 'after');
    a.engine.trigger();
    await pull.waiting;
    const stopped = a.engine.stop();
    pull.release();
    await stopped;
    expect((await a.review()).document.cursor).toBe(0);
  });

  it('does not recreate rows of a copy that was removed during a request', async () => {
    await b.createNote('from bob');
    await b.sync();
    const pull = a.browser.holdNext(isPull, 'after');
    a.engine.trigger();
    await pull.waiting;
    await a.store.removeLocalCopy(documentId);
    pull.release();
    await a.engine.settled();
    expect(await a.canonical()).toEqual({ annotations: [], replies: [] });
    expect(await a.store.getDocument(documentId)).toMatchObject({ hasLocalCopy: false, cursor: 0 });
  });
});

describe('several accounts and tabs', () => {
  it('never sends the outbox of one account under another', async () => {
    await a.createNote('by alice');
    await a.sync();
    await a.createNote('must stay with alice');
    // Another tab signs in as Bob, who is a member of the same document.
    a.browser.userId = bob.id;
    await a.sync();
    expect(a.engine.state).toMatchObject({ phase: 'halted', failure: { kind: 'signin' } });
    expect(server.state(documentId).annotations.map((annotation) => annotation.authorId)).toEqual([alice.id]);
    expect(await a.operations()).toHaveLength(1);
  });

  it('does not mistake another account\'s missing access for its own', async () => {
    const stranger = server.addUser('carol');
    a.browser.userId = stranger.id;
    await a.sync();
    expect(a.engine.state.failure?.kind).toBe('signin');
    expect((await a.review()).document.access).toBe('active');
  });

  it('lets only one of two tabs exchange changes at a time', async () => {
    const tab = a.secondTab();
    for (let index = 0; index < 3; index += 1) await a.createNote(`note ${index}`);
    let active = 0;
    let most = 0;
    a.browser.intercept = async (_request, forward) => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return forward();
    };
    await Promise.all([a.sync(), tab.sync()]);
    expect(most).toBe(1);
    expect(a.browser.count(isPush)).toBe(1);
    expect(server.document(documentId).changes).toHaveLength(3);
    await expectConverged(a, tab);
  });
});
