import Dexie from 'dexie';
import { onTestFinished } from 'vitest';
import { ReviewDb } from '../../../src/storage/db';

/**
 * Closes a simulated tab between two of its steps, a step being one database or network
 * operation. From then on every step fails, which aborts the transaction it belongs to and
 * releases locks, just as when the browser ends the process of a real tab.
 */
export class KillSwitch {
  private stepsLeft = Number.POSITIVE_INFINITY;

  get dead(): boolean {
    return this.stepsLeft <= 0;
  }

  killAfter(steps: number): void {
    this.stepsLeft = Math.min(this.stepsLeft, steps);
  }

  /** Calls off a closing that has not happened yet. */
  spare(): void {
    if (!this.dead) this.stepsLeft = Number.POSITIVE_INFINITY;
  }

  private step(): void {
    this.stepsLeft -= 1;
    if (this.dead) throw new Dexie.DatabaseClosedError('This tab was closed');
  }

  /** The tab's own connection to a database. */
  async openDb(name: string): Promise<ReviewDb> {
    const db = new ReviewDb(name);
    const guarded =
      <Request, Result>(operation: (request: Request) => Promise<Result>) =>
      async (request: Request): Promise<Result> => {
        this.step();
        return operation(request);
      };
    db.use({
      stack: 'dbcore',
      name: 'kill-switch',
      create: (core) => ({
        table: (tableName) => {
          const table = core.table(tableName);
          return {
            ...table,
            mutate: guarded((request) => table.mutate(request)),
            get: guarded((request) => table.get(request)),
            getMany: guarded((request) => table.getMany(request)),
            query: guarded((request) => table.query(request)),
            openCursor: guarded((request) => table.openCursor(request)),
            count: guarded((request) => table.count(request)),
          };
        },
      }),
    });
    await db.open();
    onTestFinished(() => db.close());
    return db;
  }

  /** A request can be sent without the tab living long enough to see the answer. */
  wrapFetch(fetcher: typeof fetch): typeof fetch {
    return async (input, init) => {
      this.step();
      const response = await fetcher(input, init);
      this.step();
      return response;
    };
  }
}
