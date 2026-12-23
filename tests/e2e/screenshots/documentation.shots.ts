import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { repositoryRoot } from '../support/environment';
import type { FixturePage } from '../support/pdf';
import { Person, waitForServiceWorker } from '../support/people';
import { openPdf, type Color, type Viewer } from '../support/viewer';

/*
 * Alex and Sam review the quickstart guide that ships with the application. The second document in
 * the library is the application's own license notices, printed to a PDF. Nothing in the pictures is
 * edited. The accounts have fixed names, so the server has to be a new one, as it is by default.
 */

const save = (page: Page, name: string) => page.screenshot({ path: join(repositoryRoot, 'docs/images', name) });
const LETTER: FixturePage = { rotate: 0, mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], items: [] };
/** The sheet on the right of Figure 1 on page 2 of the guide, with its caption. */
const LAST_SHEET = { topLeft: [406, 622], bottomRight: [518, 456] } as const;
const BESIDE_THE_EXERCISE = [560, 400] as const;

/** Highlights from the first letter of one line of the guide to the last letter of another. */
async function highlightLines(viewer: Viewer, from: RegExp, to: RegExp, color: Color): Promise<string> {
  const { page, paper } = viewer;
  await viewer.chooseTool('Highlight text');
  await viewer.chooseColor(color);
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

/** Shows the top of a page, with nothing focused or under the pointer. */
async function settle(viewer: Viewer): Promise<void> {
  await viewer.paper.evaluate((paper) => {
    paper.scrollIntoView({ block: 'start' });
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await viewer.page.mouse.move(0, 0);
}

test('pictures for the documentation', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex', { username: 'alex' });
  const sam = await Person.open(browser, 'Sam', { username: 'sam' });
  const robin = await Person.open(browser, 'Robin', { username: 'robin' });
  await Promise.all([alex.register(), sam.register(), robin.register()]);

  await alex.page.getByRole('button', { name: 'Open the quickstart guide' }).click();
  await alex.viewer.ready(1);
  const documentId = await alex.publish();
  await alex.page.getByRole('button', { name: 'Dismiss' }).click();
  await sam.accept(await alex.invite('Reviewer'));
  await robin.accept(await alex.invite('Viewer'));

  const account = await highlightLines(sam.viewer, /^You do not need an account/, /unless you choose to share/, 'Green');
  await sam.viewer.comment(account, 'Is this also true while I am signed in?');
  await expect(alex.viewer.thread(account)).toContainText('signed in');
  await alex.viewer.reply(account, 'Yes. Only “Upload and share” sends a document.');
  await alex.viewer.thread(account).getByRole('button', { name: 'Resolve' }).click();

  await alex.viewer.goToPage(2);
  await sam.viewer.goToPage(2);
  const lead = await highlightLines(alex.viewer, /^Pick a tool and a color/, /discussion\.$/, 'Yellow');
  await alex.viewer.comment(lead, 'Should we say where the discussion opens?');
  await expect(sam.viewer.thread(lead)).toContainText('discussion opens');
  await sam.viewer.reply(lead, 'Yes: in the list next to the page.');
  const figure = await sam.viewer.drawArea(LETTER, LAST_SHEET.topLeft, LAST_SHEET.bottomRight, 'Blue');
  await sam.viewer.comment(figure, 'Exported pages also show the number of each mark. Can the figure show them?');
  await expect(alex.viewer.thread(figure)).toContainText('Exported pages');
  await alex.viewer.addNote(LETTER, BESIDE_THE_EXERCISE, 'Good exercise. Move it above the figure?', 'Pink');
  await expect(alex.viewer.thread(lead)).toContainText('next to the page');
  await alex.viewer.expectState('current');
  await alex.viewer.openThread(lead);
  await settle(alex.viewer);
  await save(alex.page, 'review.png');

  await alex.invite('Reviewer');
  await alex.page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(alex.page.getByRole('dialog').getByRole('button', { name: 'Revoke' })).toBeVisible();
  await save(alex.page, 'sharing.png');
  await alex.page.keyboard.press('Escape');

  // Sam edits a comment on two devices, one of them without a connection.
  const laptop = await Person.open(browser, 'Sam', { username: 'sam' });
  await laptop.signIn();
  await laptop.page.goto(`/#/doc/${documentId}`);
  await laptop.viewer.ready(1);
  await laptop.viewer.goToPage(2);
  await laptop.viewer.expectState('current');
  await waitForServiceWorker(laptop.page);
  await laptop.context.setOffline(true);
  await laptop.viewer.expectState('offline');
  await laptop.viewer.comment(figure, 'Exported pages also show the number of each mark. Please add 1 to 3 to the figure.');
  await settle(laptop.viewer);
  await laptop.viewer.status.getByRole('button').click();
  await save(laptop.page, 'offline.png');
  await laptop.page.keyboard.press('Escape');

  await sam.viewer.comment(figure, 'Please add the numbers of the marks to the sheet on the right.');
  await sam.viewer.expectState('current');
  await laptop.context.setOffline(false);
  await laptop.viewer.expectState('attention');
  await laptop.viewer.attention.evaluate((list) => list.scrollIntoView({ block: 'start' }));
  await settle(laptop.viewer);
  await save(laptop.page, 'conflict.png');

  // A second document, which Sam shares with Alex, and an exported copy opened again.
  await sam.page.goto('/third-party-notices.txt');
  const notices = await sam.page.pdf({ format: 'Letter', margin: { top: '1in', bottom: '1in', left: '1in', right: '1in' } });
  await sam.page.goto('/');
  await openPdf(sam.page, { name: 'Third-party notices.pdf', buffer: notices });
  await sam.viewer.addNote(LETTER, [540, 700], 'Is this list generated?', 'Orange');
  await sam.publish();
  await alex.viewer.openThread(figure);
  const exported = await alex.viewer.exportAs('Annotated PDF');
  await alex.accept(await sam.invite('Reviewer'));
  await alex.page.getByRole('link', { name: 'Library' }).click();
  await openPdf(alex.page, { name: exported.name, buffer: Buffer.from(exported.bytes) });
  await alex.page.getByRole('link', { name: 'Library' }).click();
  await expect(alex.page.getByRole('list', { name: 'Shared documents' }).getByRole('listitem')).toHaveCount(2);
  await alex.page.setViewportSize({ width: 1280, height: 540 });
  await save(alex.page, 'library.png');

  // The part of a phone's screen that is left below the address bar.
  await alex.page.setViewportSize({ width: 390, height: 664 });
  await alex.page.goto(`/#/doc/${documentId}`);
  await alex.viewer.ready();
  await alex.viewer.goToPage(2);
  await settle(alex.viewer);
  await save(alex.page, 'phone.png');
});
