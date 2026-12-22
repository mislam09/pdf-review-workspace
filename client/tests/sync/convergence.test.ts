import { describe, expect, it } from 'vitest';
import { CommandError } from '../../src/storage/commandError';
import type { StoreEnvironment } from '../../src/storage/profileStore';
import { Device } from './support/device';
import { isPush, isSnapshot } from './support/fakeBrowser';
import { FakeServer } from './support/fakeServer';
import { tickingEnvironment } from './support/fixtures';

/** Small, fast and reproducible: a failing seed can be run again on its own. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const STEPS = 140;

/** What became of the text a device wrote last into one mark or reply. */
interface Draft {
  readonly entityId: string;
  readonly text: string;
}

class Simulation {
  readonly server = new FakeServer();
  readonly devices: Device[] = [];
  /** Creations and edits whose text must still be somewhere at the end. */
  readonly drafts = new Map<Device, Map<string, Draft>>();
  /** For every text somebody typed, all the texts that had been on their screen before. */
  readonly seenBefore = new Map<string, Set<string>>();
  readonly typedOn = new Map<string, Device>();
  /** Edit forms that stay open while the mark may change underneath. */
  private readonly forms = new Map<Device, { readonly markId: string; readonly revision: number; readonly seen: Set<string> }>();
  private readonly seen = new Map<Device, Set<string>>();
  private counter = 0;

  constructor(readonly random: () => number) {}

  /** IDs and times decide ties in sorting, so they have to be repeatable as well. */
  private environment(): StoreEnvironment {
    const digits = (length: number): string =>
      Array.from({ length }, () => Math.floor(this.random() * 16).toString(16)).join('');
    return tickingEnvironment(() => `${digits(8)}-${digits(4)}-4${digits(3)}-8${digits(3)}-${digits(12)}`);
  }

  async setUp(): Promise<void> {
    const { server } = this;
    const owner = server.addUser('owner');
    const reviewer = server.addUser('reviewer');
    const documentId = server.addDocument(owner, [[reviewer, 'reviewer']]);
    // Two devices of the same person can also conflict with each other.
    for (const user of [owner, reviewer, reviewer]) {
      const device = await Device.open(server, user, documentId, this.environment());
      this.devices.push(device);
      this.drafts.set(device, new Map());
      this.seen.set(device, new Set());
      device.browser.intercept = (_request, forward) => this.unreliable(forward);
    }
  }

  chance(probability: number): boolean {
    return this.random() < probability;
  }

  pick<T>(items: readonly T[]): T | undefined {
    return items[Math.floor(this.random() * items.length)];
  }

  /** Loses requests, loses responses, fails, and delays, so that devices overtake each other. */
  private async unreliable(forward: () => Response): Promise<Response> {
    if (this.chance(0.1)) throw new TypeError('request lost');
    if (this.chance(0.05)) return new Response('', { status: 503 });
    for (let turns = Math.floor(this.random() * 4); turns > 0; turns -= 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const response = forward();
    if (this.chance(0.15)) throw new TypeError('response lost');
    return response;
  }

  /** One random user action. Refusals such as "already deleted" are part of normal use. */
  async act(device: Device): Promise<void> {
    const { documentId, commands } = device;
    const text = `text ${(this.counter += 1)}`;
    const drafts = this.drafts.get(device)!;
    const { marks, attention } = await device.review();
    const seen = this.seen.get(device)!;
    for (const { body, replies } of marks) for (const shown of [body, ...replies.map((reply) => reply.body)]) seen.add(shown);
    this.seenBefore.set(text, new Set(seen));
    this.typedOn.set(text, device);
    const mark = this.pick(marks);
    const reply = mark && this.pick(mark.replies);
    const choice = this.random();
    try {
      if (attention.length > 0 && this.chance(0.15)) return await this.settle(device);
      const form = this.forms.get(device);
      if (form && this.chance(0.15)) {
        this.forms.delete(device);
        this.seenBefore.set(text, form.seen);
        await commands.updateMark(documentId, form.markId, { body: text }, form.revision);
        drafts.set(form.markId, { entityId: form.markId, text });
        return;
      }
      if (!form && mark?.permissions.edit && this.chance(0.2)) {
        this.forms.set(device, { markId: mark.id, revision: mark.revision, seen: new Set(seen) });
        return;
      }
      if (!mark || choice < 0.15) {
        const entityId = await device.createNote(text, { pageIndex: Math.floor(this.random() * 3) });
        drafts.set(entityId, { entityId, text });
      } else if (choice < 0.45) {
        if (!mark.permissions.edit) return;
        await commands.updateMark(documentId, mark.id, { body: text }, mark.revision);
        drafts.set(mark.id, { entityId: mark.id, text });
      } else if (choice < 0.6) {
        if (mark.permissions.resolve) await commands.setResolved(documentId, mark.id, !mark.resolved, mark.revision);
      } else if (choice < 0.7) {
        if (!mark.permissions.delete) return;
        await commands.deleteMark(documentId, mark.id, mark.revision);
        // Deleting a thread gives up the texts in it.
        for (const { id } of [mark, ...mark.replies]) drafts.delete(id);
      } else if (choice < 0.85 || !reply) {
        const entityId = await commands.createReply(documentId, mark.id, text);
        drafts.set(entityId, { entityId, text });
      } else if (choice < 0.95) {
        if (!reply.permissions.edit) return;
        await commands.updateReply(documentId, reply.id, text, reply.revision);
        drafts.set(reply.id, { entityId: reply.id, text });
      } else if (reply.permissions.delete) {
        await commands.deleteReply(documentId, reply.id, reply.revision);
        drafts.delete(reply.id);
      }
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
    }
  }

  /** Decides one item under "Changes need attention" in any of the ways offered for it. */
  async settle(device: Device): Promise<void> {
    const { documentId, commands } = device;
    const item = this.pick(await device.attention());
    if (!item) return;
    const drafts = this.drafts.get(device)!;
    const { opId, entityId } = item.op;
    const offered = Object.entries(item.options).flatMap(([name, available]) => (available ? [name] : []));
    const choice = this.pick(offered);
    // A user never ends up with an item that cannot be settled at all.
    expect(choice, JSON.stringify(item)).toBeDefined();
    const giveUp = (): void => {
      drafts.delete(entityId);
      for (const dependent of item.dependents) drafts.delete(dependent.entityId);
    };
    switch (choice) {
      case 'keepServer':
        await commands.resolveConflict(documentId, opId, 'keep', null);
        return giveUp();
      case 'reapply':
        await commands.resolveConflict(documentId, opId, 'reapply', item.remote?.revision ?? null);
        // The decision was made with the other version in view.
        if (item.mine && item.remote) this.seenBefore.get(item.mine.body)?.add(item.remote.body);
        return;
      case 'restoreAsNew': {
        const newId = await commands.resolveConflict(documentId, opId, 'restoreAsNew', null);
        drafts.delete(entityId);
        if (newId && item.mine) drafts.set(newId, { entityId: newId, text: item.mine.body });
        return;
      }
      case 'retry':
        return commands.retryRejected(documentId, opId);
      default:
        await commands.discardRefused(documentId, opId);
        giveUp();
    }
  }

  async run(): Promise<void> {
    for (let step = 0; step < STEPS; step += 1) {
      const device = this.pick(this.devices)!;
      const choice = this.random();
      if (choice < 0.75) await this.act(device);
      else if (choice < 0.8) device.browser.offline = !device.browser.offline;
      else if (choice < 0.85) await device.restart();
      // The server forgets its history, so whoever is behind has to start from a snapshot.
      else if (choice < 0.87) this.server.prunedBefore = this.server.document(device.documentId).latestSequence;
      // Not awaited: exchanges of several devices overlap with each other and with edits.
      else device.engine.retryNow();
    }
  }

  /** Repairs the network and lets everybody exchange until nothing changes any more. */
  async settleAll(): Promise<void> {
    for (const device of this.devices) {
      await device.engine.settled();
      device.browser.offline = false;
      device.browser.intercept = null;
    }
    for (let round = 0; round < 2; round += 1) for (const device of this.devices) await device.sync();
  }
}

describe('random edits over an unreliable network', () => {
  it.each(Array.from({ length: 40 }, (_, index) => index + 1))('converge without losing a draft (seed %i)', async (seed) => {
    const simulation = new Simulation(seededRandom(seed));
    await simulation.setUp();
    await simulation.run();
    await simulation.settleAll();

    const { server, devices, drafts } = simulation;
    const { documentId } = devices[0]!;
    const document = server.document(documentId);
    const written = document.changes.map((change) => change.opId);
    expect(new Set(written).size).toBe(written.length);

    // Nobody ever replaces a text without having seen it.
    for (const [text, replaced] of server.replacedTexts) {
      const own = simulation.typedOn.get(replaced) === simulation.typedOn.get(text);
      expect(own || simulation.seenBefore.get(text)!.has(replaced), `"${text}" replaced "${replaced}"`).toBe(true);
    }

    for (const device of devices) {
      expect(await device.canonical()).toEqual(server.state(documentId));
      expect(device.engine.state).toMatchObject({ phase: 'idle', connected: true });
      const operations = await device.operations();
      // Whatever is left waits behind something the user has to decide.
      expect((await device.review()).counts).toMatchObject({ acknowledged: 0 });
      const attention = await device.attention();
      const accounted = new Set(attention.flatMap((item) => [item.op.seq, ...item.dependents.map((dependent) => dependent.seq)]));
      expect(operations.filter((operation) => !accounted.has(operation.seq))).toEqual([]);

      for (const { entityId, text } of drafts.get(device)!.values()) {
        const refused = operations.some(
          (operation) => operation.entityId === entityId && JSON.stringify(operation.payload).includes(`"${text}"`),
        );
        expect(server.acceptedTexts.has(text) || refused, `"${text}" of ${entityId}`).toBe(true);
      }
    }
  });

  it('meet every kind of trouble', async () => {
    const seen = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5]) {
      const simulation = new Simulation(seededRandom(seed));
      await simulation.setUp();
      await simulation.run();
      await simulation.settleAll();
      const document = simulation.server.document(simulation.devices[0]!.documentId);
      for (const { result } of document.receipts.values()) seen.add(result.code ?? result.status);
      const sent = simulation.devices
        .flatMap((device) => device.browser.requests.filter(isPush))
        .flatMap((request) => (request.body as { operations: { opId: string }[] }).operations.map(({ opId }) => opId));
      if (new Set(sent).size < sent.length) seen.add('repeated');
      // One snapshot is part of the download.
      if (simulation.devices.some((device) => device.browser.count(isSnapshot) > 1)) seen.add('rebuilt');
    }
    expect([...seen].sort()).toEqual(['accepted', 'entity_deleted', 'parent_deleted', 'rebuilt', 'repeated', 'stale_revision']);
  });

  it('happen in the same way for the same seed', async () => {
    const history = async (): Promise<unknown> => {
      const simulation = new Simulation(seededRandom(7));
      await simulation.setUp();
      await simulation.run();
      await simulation.settleAll();
      const { changes } = simulation.server.document(simulation.devices[0]!.documentId);
      return changes.map(({ opId, annotation, reply }) => [opId, (annotation ?? reply).body, (annotation ?? reply).revision]);
    };
    expect(await history()).toEqual(await history());
  });
});
