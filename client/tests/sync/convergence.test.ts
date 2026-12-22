import { describe, expect, it } from 'vitest';
import { isPush, isSnapshot } from './support/fakeBrowser';
import { seededRandom, Simulation, type SimulationOptions } from './support/simulation';

async function simulate(seed: number, options?: SimulationOptions): Promise<Simulation> {
  const simulation = new Simulation(seededRandom(seed), options);
  await simulation.setUp();
  await simulation.run();
  await simulation.settleAll();
  return simulation;
}

async function expectNothingLost({ desks, documentId, seenBefore, server, typedAt }: Simulation): Promise<void> {
  const written = server.document(documentId).changes.map((change) => change.opId);
  expect(new Set(written).size).toBe(written.length);

  // Nobody ever replaces a text of somebody else, or of their other device, without having seen it.
  for (const [text, replaced] of server.replacedTexts) {
    const own = typedAt.get(replaced) === typedAt.get(text);
    expect(own || seenBefore.get(text)!.has(replaced), `"${text}" replaced "${replaced}"`).toBe(true);
  }

  for (const { drafts, tabs } of desks) {
    for (const { device } of tabs) {
      expect(await device.canonical()).toEqual(server.state(documentId));
      expect(device.engine.state).toMatchObject({ phase: 'idle', connected: true });
    }
    const { device } = tabs[0]!;
    const operations = await device.operations();
    // Whatever is left waits behind something the user has to decide.
    const { attention, counts } = await device.review();
    expect(counts.acknowledged).toBe(0);
    const accounted = new Set(attention.flatMap((item) => [item.op.seq, ...item.dependents.map((dependent) => dependent.seq)]));
    expect(operations.filter((operation) => !accounted.has(operation.seq))).toEqual([]);

    for (const [entityId, { text }] of drafts) {
      const refused = operations.some(
        (operation) => operation.entityId === entityId && JSON.stringify(operation.payload).includes(`"${text}"`),
      );
      expect(server.acceptedTexts.has(text) || refused, `"${text}" of ${entityId}`).toBe(true);
    }
  }
}

const seeds = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);

describe('random edits over an unreliable network, in tabs that are closed at any moment', () => {
  it.each(seeds(40))('converge without losing a draft (seed %i)', async (seed) => {
    await expectNothingLost(await simulate(seed));
  });

  it.each(seeds(20))('do so even if tabs cannot lock each other out (seed %i)', async (seed) => {
    await expectNothingLost(await simulate(seed, { sharedLocks: false }));
  });

  it('meet every kind of trouble', async () => {
    const seen = new Set<string>();
    let crashes = 0;
    let overtakenForms = 0;
    for (const seed of seeds(10)) {
      const simulation = await simulate(seed);
      crashes += simulation.crashes;
      overtakenForms += simulation.overtakenForms;
      const document = simulation.server.document(simulation.documentId);
      for (const { result } of document.receipts.values()) seen.add(result.code ?? result.status);
      const browsers = simulation.desks.map((desk) => desk.first.browser);
      const sent = browsers
        .flatMap((browser) => browser.requests.filter(isPush))
        .flatMap((request) => (request.body as { operations: { opId: string }[] }).operations.map(({ opId }) => opId));
      if (new Set(sent).size < sent.length) seen.add('repeated');
      // One snapshot is part of the download.
      if (browsers.some((browser) => browser.count(isSnapshot) > 1)) seen.add('rebuilt');
    }
    expect([...seen].sort()).toEqual(['accepted', 'entity_deleted', 'parent_deleted', 'rebuilt', 'repeated', 'stale_revision']);
    expect(crashes).toBeGreaterThan(10);
    expect(overtakenForms).toBeGreaterThan(0);
  });

  it('happen in the same way for the same seed', async () => {
    const history = async (): Promise<unknown> => {
      const { server, documentId } = await simulate(7);
      return server
        .document(documentId)
        .changes.map(({ opId, annotation, reply }) => [opId, (annotation ?? reply).body, (annotation ?? reply).revision]);
    };
    expect(await history()).toEqual(await history());
  });
});
