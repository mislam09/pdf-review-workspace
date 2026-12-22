import { expect } from 'vitest';
import { SharedLibrary } from '../../../src/auth/sharedLibrary';
import { CommandError } from '../../../src/storage/commandError';
import type { StoreEnvironment } from '../../../src/storage/profileStore';
import { inMemoryLocks } from '../../../src/sync/singleFlight';
import { Device } from './device';
import { FakeServer, type ServerUser } from './fakeServer';
import { tickingEnvironment } from './fixtures';
import { KillSwitch } from './killSwitch';

/** Small, fast and reproducible: a failing seed can be run again on its own. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const STEPS = 160;

interface SimulatedTab {
  readonly device: Device;
  readonly life: KillSwitch;
}

/** An edit form that stays open while the mark may change underneath. */
interface OpenForm {
  readonly markId: string;
  readonly revision: number;
  readonly seen: Set<string>;
}

interface Draft {
  readonly text: string;
  /** The mark itself, or the one a reply belongs to. */
  readonly markId: string;
}

/** One person at one computer, with any number of tabs over the same database. */
class Desk {
  readonly tabs: SimulatedTab[] = [];
  /** Text last written into each mark or reply; it must still be somewhere at the end. */
  readonly drafts = new Map<string, Draft>();
  /** Every text that was on the screen so far. */
  readonly seen = new Set<string>();
  form: OpenForm | null = null;

  constructor(readonly first: Device) {}
}

export interface SimulationOptions {
  /** Without `navigator.locks` nothing keeps two tabs from exchanging changes at the same time. */
  readonly sharedLocks: boolean;
}

/** People editing one document over an unreliable network, in tabs that can close at any moment. */
export class Simulation {
  readonly server = new FakeServer();
  readonly desks: Desk[] = [];
  /** For every text somebody typed, all the texts that had been on their screen before. */
  readonly seenBefore = new Map<string, Set<string>>();
  readonly typedAt = new Map<string, Desk>();
  /** How often a tab was closed in the middle of something. */
  crashes = 0;
  /** How often a form was saved after somebody else had replaced the text it was opened on. */
  overtakenForms = 0;
  documentId = '';
  private reviewer: ServerUser | null = null;
  private counter = 0;

  constructor(
    readonly random: () => number,
    readonly options: SimulationOptions = { sharedLocks: true },
  ) {}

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
    this.reviewer = reviewer;
    this.documentId = server.addDocument(owner, [[reviewer, 'reviewer']]);
    // Two devices of the same person can also conflict with each other.
    for (const user of [owner, reviewer, reviewer]) {
      const desk = new Desk(await Device.open(server, user, this.documentId, this.environment()));
      this.desks.push(desk);
      await this.openTab(desk);
      desk.first.browser.intercept = (_request, forward) => this.unreliable(forward);
    }
  }

  chance(probability: number): boolean {
    return this.random() < probability;
  }

  pick<T>(items: readonly T[]): T | undefined {
    return items[Math.floor(this.random() * items.length)];
  }

  private async openTab(desk: Desk): Promise<void> {
    const life = new KillSwitch();
    const { first } = desk;
    const db = await life.openDb(first.db.name);
    const locks = this.options.sharedLocks ? first.locks : inMemoryLocks();
    desk.tabs.push({ device: first.secondTab({ db, fetch: life.wrapFetch(first.browser.fetch), locks }), life });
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
  private async act(desk: Desk, { device, life }: SimulatedTab): Promise<void> {
    try {
      await this.edit(desk, device);
    } catch (error) {
      // Nobody was told that the change was saved.
      if (!life.dead && !(error instanceof CommandError)) throw error;
    }
    // An edit normally starts an exchange. Without one it waits, so several edits pile up.
    if (this.chance(0.6)) device.engine.retryNow();
  }

  private async edit(desk: Desk, device: Device): Promise<void> {
    const { commands } = device;
    const { documentId } = this;
    const { drafts, seen } = desk;
    const text = `text ${(this.counter += 1)}`;
    const { marks, attention } = await device.review();
    for (const { body, replies } of marks) for (const shown of [body, ...replies.map((reply) => reply.body)]) seen.add(shown);
    this.seenBefore.set(text, new Set(seen));
    this.typedAt.set(text, desk);
    // Half of the time everybody works on the same mark, or they would hardly ever collide.
    const { form } = desk;
    const others = marks.filter(({ id }) => id !== form?.markId);
    const mark = this.chance(0.5) ? others.find(({ permissions }) => permissions.edit) : this.pick(others);
    const reply = mark && this.pick(mark.replies);
    const choice = this.random();
    if (attention.length > 0 && this.chance(0.3)) return this.settle(desk, device);
    if (form && this.chance(0.15)) {
      desk.form = null;
      this.seenBefore.set(text, form.seen);
      const current = marks.find(({ id }) => id === form.markId)?.body;
      if (current !== undefined && !form.seen.has(current) && this.typedAt.get(current) !== desk) this.overtakenForms += 1;
      await commands.updateMark(documentId, form.markId, { body: text }, form.revision);
      drafts.set(form.markId, { text, markId: form.markId });
      return;
    }
    if (!form && mark?.permissions.edit && this.chance(0.2)) {
      desk.form = { markId: mark.id, revision: mark.revision, seen: new Set(seen) };
      return;
    }
    if (!mark || choice < 0.15) {
      const markId = await device.createNote(text, { pageIndex: Math.floor(this.random() * 3) });
      drafts.set(markId, { text, markId });
    } else if (choice < 0.45) {
      if (!mark.permissions.edit) return;
      await commands.updateMark(documentId, mark.id, { body: text }, mark.revision);
      drafts.set(mark.id, { text, markId: mark.id });
    } else if (choice < 0.6) {
      if (mark.permissions.resolve) await commands.setResolved(documentId, mark.id, !mark.resolved, mark.revision);
    } else if (choice < 0.64) {
      if (!mark.permissions.delete) return;
      await commands.deleteMark(documentId, mark.id, mark.revision);
      // Deleting a thread gives up the texts in it, also a reply just written in another tab.
      for (const [id, { markId }] of drafts) if (markId === mark.id) drafts.delete(id);
    } else if (choice < 0.85 || !reply) {
      drafts.set(await commands.createReply(documentId, mark.id, text), { text, markId: mark.id });
    } else if (choice < 0.95) {
      if (!reply.permissions.edit) return;
      await commands.updateReply(documentId, reply.id, text, reply.revision);
      drafts.set(reply.id, { text, markId: mark.id });
    } else if (reply.permissions.delete) {
      await commands.deleteReply(documentId, reply.id, reply.revision);
      drafts.delete(reply.id);
    }
  }

  /** Decides one item under "Changes need attention" in any of the ways offered for it. */
  private async settle({ drafts, seen }: Desk, device: Device): Promise<void> {
    const { commands } = device;
    const { documentId } = this;
    const item = this.pick(await device.attention());
    if (!item) return;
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
        if (item.mine && item.remote) {
          this.seenBefore.get(item.mine.body)?.add(item.remote.body);
          seen.add(item.remote.body);
        }
        return;
      case 'restoreAsNew': {
        const newId = await commands.resolveConflict(documentId, opId, 'restoreAsNew', null);
        drafts.delete(entityId);
        if (newId && item.mine) {
          const markId = 'annotationId' in item.mine ? item.mine.annotationId : newId;
          drafts.set(newId, { text: item.mine.body, markId });
          for (const [id, draft] of drafts) if (draft.markId === entityId) drafts.set(id, { ...draft, markId: newId });
        }
        return;
      }
      case 'retry':
        return commands.retryRejected(documentId, opId);
      case 'discard':
        await commands.discardRefused(documentId, opId);
        return giveUp();
    }
  }

  private async replaceDeadTabs(desk: Desk): Promise<void> {
    for (const tab of [...desk.tabs]) {
      if (!tab.life.dead) continue;
      this.crashes += 1;
      desk.tabs.splice(desk.tabs.indexOf(tab), 1);
      await tab.device.engine.stop();
    }
    if (desk.tabs.length === 0) await this.openTab(desk);
  }

  /** The list of documents is what tells a person that they were removed or invited again. */
  private async refreshLibrary({ first }: Desk): Promise<void> {
    const wasOffline = first.browser.offline;
    const { intercept } = first.browser;
    Object.assign(first.browser, { offline: false, intercept: null });
    await new SharedLibrary(first.api).refresh(first.store);
    Object.assign(first.browser, { offline: wasOffline, intercept });
  }

  async run(): Promise<void> {
    for (let step = 0; step < STEPS; step += 1) {
      const desk = this.pick(this.desks)!;
      await this.replaceDeadTabs(desk);
      const tab = this.pick(desk.tabs)!;
      const choice = this.random();
      if (choice < 0.5) await this.act(desk, tab);
      // Two tabs at the same moment, possibly on the same mark.
      else if (choice < 0.58) await Promise.all(desk.tabs.map((each) => this.act(desk, each)));
      else if (choice < 0.62) desk.first.browser.offline = !desk.first.browser.offline && this.chance(0.5);
      else if (choice < 0.67) tab.life.killAfter(1 + Math.floor(this.random() * 25));
      else if (choice < 0.71 && desk.tabs.length < 3) await this.openTab(desk);
      // The server forgets its history, so whoever is behind has to start from a snapshot.
      else if (choice < 0.73) this.server.prunedBefore = this.server.document(this.documentId).latestSequence;
      else if (choice < 0.75) this.server.setRole(this.documentId, this.reviewer!, this.pick(['viewer', 'reviewer', 'reviewer', null])!);
      else if (choice < 0.79) await this.refreshLibrary(desk);
      // A live notification reaches some of the devices. Nobody waits for the exchanges it
      // starts, so they overlap with each other and with edits.
      else for (const { tabs } of this.desks) if (this.chance(0.5)) this.pick(tabs)?.device.engine.retryNow();
    }
  }

  /** Repairs everything and lets everybody exchange until nothing changes any more. */
  async settleAll(): Promise<void> {
    this.server.setRole(this.documentId, this.reviewer!, 'reviewer');
    for (const desk of this.desks) {
      for (const { device } of desk.tabs) await device.engine.settled();
      await this.replaceDeadTabs(desk);
      for (const { life } of desk.tabs) life.spare();
      desk.first.browser.offline = false;
      desk.first.browser.intercept = null;
      await this.refreshLibrary(desk);
    }
    for (let round = 0; round < 2; round += 1) {
      for (const desk of this.desks) for (const { device } of desk.tabs) await device.sync();
    }
  }
}
