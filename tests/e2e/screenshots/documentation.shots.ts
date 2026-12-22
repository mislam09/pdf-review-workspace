import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { repositoryRoot } from '../support/environment';
import type { FixturePage } from '../support/pdf';
import { Person } from '../support/people';
import { Viewer } from '../support/viewer';

/*
 * The people in the pictures are called after their roles, and the document is the quickstart
 * guide that ships with the application. Nothing in the pictures is edited.
 */

const save = (page: Page, name: string) => page.screenshot({ path: join(repositoryRoot, 'docs/images', name) });
const LETTER: FixturePage = { rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [] };

/** Highlights from the first letter of one line of the guide to the last letter of another. */
async function highlightLines(viewer: Viewer, from: RegExp, to: RegExp, color: string): Promise<string> {
  const { page, paper } = viewer;
  await viewer.chooseTool('Highlight text');
  await page.getByRole('radio', { name: color, exact: true }).check({ force: true });
  const before = await page.getByRole('article').count();
  const line = (text: RegExp) => paper.locator('span').filter({ hasText: text }).last();
  await line(to).scrollIntoViewIfNeeded();
  const [start, end] = [await line(from).boundingBox(), await line(to).boundingBox()];
  if (!start || !end) throw new Error('The guide no longer contains the text for the picture.');
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole('article')).toHaveCount(before + 1);
  await viewer.chooseTool('Select');
  const id = await page.getByRole('article').last().getAttribute('data-thread-id');
  return id as string;
}

test('pictures for the documentation', async ({ browser }) => {
  const owner = await Person.open(browser, 'Owner');
  const reviewer = await Person.open(browser, 'Reviewer');
  await Promise.all([owner.register(), reviewer.register()]);
  await owner.page.getByRole('button', { name: 'Open the quickstart guide' }).click();
  await owner.viewer.ready(1);
  const first = await highlightLines(owner.viewer, /^You do not need an account/, /unless you choose to share/, 'Yellow');
  await owner.viewer.comment(first, 'Should we say here that the original file never changes?');
  const documentId = await owner.publish();
  const link = await owner.invite('Reviewer');
  await reviewer.accept(link);

  await reviewer.viewer.reply(first, 'The section above already does. I would leave it.');
  const area = await reviewer.viewer.drawArea(LETTER, [66, 404], [546, 262], 'Blue');
  await reviewer.viewer.comment(area, 'Good overview. Could the three kinds go into a table?');
  await reviewer.viewer.addNote(LETTER, [548, 700], 'Shorten this introduction to one sentence.', 'Pink');
  await expect(owner.page.getByRole('article')).toHaveCount(3);
  await owner.viewer.expectState('current');
  await owner.viewer.openThread(first);
  await save(owner.page, 'review.png');

  await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(owner.page.getByRole('dialog')).toContainText('Reviewer');
  await save(owner.page, 'sharing.png');
  await owner.page.keyboard.press('Escape');

  // The same person edits a comment on two devices, one of them without a connection.
  const tablet = await Person.open(browser, 'Reviewer', { username: reviewer.username });
  await tablet.signIn();
  await tablet.page.goto(`/#/doc/${documentId}`);
  await tablet.viewer.ready(1);
  await tablet.viewer.expectState('current');
  await tablet.context.setOffline(true);
  await tablet.viewer.expectState('offline');
  await tablet.viewer.comment(area, 'Could the three kinds go into a table with examples?');
  await save(tablet.page, 'offline.png');
  await reviewer.viewer.comment(area, 'Good overview, no change needed.');
  await reviewer.viewer.expectState('current');
  await tablet.context.setOffline(false);
  await tablet.viewer.expectState('attention');
  await expect(tablet.viewer.attention).toBeVisible();
  await save(tablet.page, 'conflict.png');

  await owner.page.getByRole('link', { name: 'Library' }).click();
  await owner.page.getByRole('button', { name: 'Open the quickstart guide' }).first().click();
  await owner.viewer.ready(1);
  await owner.page.getByRole('link', { name: 'Library' }).click();
  await expect(owner.page.getByRole('list', { name: 'Shared documents' }).getByRole('listitem')).toHaveCount(1);
  await save(owner.page, 'library.png');

  await owner.page.setViewportSize({ width: 390, height: 780 });
  await owner.page.goto(`/#/doc/${documentId}`);
  await owner.viewer.ready(1);
  await save(owner.page, 'phone.png');
});
