import { expect, type Browser } from '@playwright/test';
import { fixturePage } from './geometry';
import { fixtures, type FixturePage } from './pdf';
import { Person } from './people';
import { clientCursor, clientReview, serverReview, serverSequence } from './storage';
import { openPdf } from './viewer';

export const SHARED_FILE = 'text-mixed-sizes.pdf';
export const firstPage = (): FixturePage => fixturePage(fixtures[SHARED_FILE], 0);

/** Alex owns a published document and Sam reviews it, each in a browser of their own. */
export async function shareDocument(
  browser: Browser,
  options: { samUrl?: string; role?: 'Reviewer' | 'Viewer' } = {},
): Promise<{ alex: Person; sam: Person; documentId: string }> {
  const [alex, sam] = await Promise.all([
    Person.open(browser, 'Alex'),
    Person.open(browser, 'Sam', { url: options.samUrl }),
  ]);
  await Promise.all([alex.register(), sam.register()]);
  await openPdf(alex.page, SHARED_FILE);
  const documentId = await alex.publish();
  const link = new URL(await alex.invite(options.role ?? 'Reviewer'));
  await sam.accept(`${options.samUrl ?? link.origin + '/'}${link.hash}`);
  return { alex, sam, documentId };
}

/** Everybody shows "Up to date", has taken over the last change and holds exactly the rows that PostgreSQL holds. */
export async function expectConverged(documentId: string, people: readonly Person[]): Promise<void> {
  await expect(async () => {
    const [server, sequence] = [await serverReview(documentId), await serverSequence(documentId)];
    for (const person of people) {
      expect(await clientReview(person.page, documentId), `${person.displayName}'s copy`).toEqual(server);
      expect(await clientCursor(person.page, documentId), `last change that ${person.displayName} has`).toBe(sequence);
    }
  }).toPass({ timeout: 45_000 });
  for (const person of people) await person.viewer.expectState('current');
}
