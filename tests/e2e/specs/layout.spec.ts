import { expect, test, type Page } from '@playwright/test';
import { Person } from '../support/people';
import { firstPage, SHARED_FILE } from '../support/scenario';
import { openPdf, Viewer } from '../support/viewer';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'small laptop', width: 1024, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 375, height: 740 },
];

async function expectUsableLayout(page: Page): Promise<void> {
  const problems = await page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`page is ${root.scrollWidth - root.clientWidth}px too wide`);
    const dialog = document.querySelector('dialog[open]');
    for (const control of (dialog ?? document).querySelectorAll<HTMLElement>('button, a, input, select, textarea')) {
      const box = control.getBoundingClientRect();
      if (!control.checkVisibility({ visibilityProperty: true }) || box.width === 0 || control.closest('.visually-hidden')) continue;
      const name = control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName;
      if (box.left < -1 || box.right > innerWidth + 1) found.push(`"${name}" reaches outside the window`);
      if (control.matches('button, a') && !name && !control.title) found.push(`${control.outerHTML.slice(0, 80)} has no name`);
    }
    return found;
  });
  expect(problems).toEqual([]);
}

for (const { name, width, height } of SIZES) {
  test(`E14 library, review page and dialogs fit a ${name} window`, async ({ browser }) => {
    const alex = await Person.open(browser, 'Alex');
    const { page, viewer } = alex;
    await page.setViewportSize({ width, height });
    await expectUsableLayout(page);
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    await expectUsableLayout(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await alex.register();

    await openPdf(page, SHARED_FILE);
    await expectUsableLayout(page);
    const openComments = page.getByRole('button', { name: /^Comments/ });
    const hasDrawer = await openComments.isVisible();
    expect(hasDrawer).toBe(width < 900);
    if (hasDrawer) {
      await openComments.click();
      await expect(viewer.comments).toBeVisible();
      await expectUsableLayout(page);
      await page.keyboard.press('Escape');
      await expect(viewer.comments).toBeHidden();
    } else {
      await expect(viewer.comments).toBeVisible();
      await viewer.addNote(firstPage(), [300, 420], 'A comment with averyveryverylongwordthatcannotbebrokenanywhereatallandneedstowrap');
      await expectUsableLayout(page);
    }
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const share = page.getByRole('dialog', { name: 'Share document' });
    await expect(share).toBeVisible();
    await expectUsableLayout(page);
    await page.keyboard.press('Escape');
    await expect(share).toHaveCount(0);
    await page.getByRole('link', { name: 'Library' }).click();
    await page.getByRole('button', { name: /^Actions for/ }).click();
    await expectUsableLayout(page);
    expect(alex.problems).toEqual([]);
  });
}

test('E14 a mark can be made, discussed and removed with the keyboard alone', async ({ page }) => {
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  /** Presses Tab until the element with this name has focus, the way a keyboard user gets there. */
  const tabTo = async (role: 'button' | 'radio' | 'link' | 'application', name: string | RegExp) => {
    const target = page.getByRole(role, { name }).first();
    for (let presses = 0; presses < 80; presses += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return target;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab never reached ${role} "${name}"`);
  };
  const tools = page.getByRole('radio', { name: 'Select' });
  await tools.focus();
  for (let steps = 0; steps < 3; steps += 1) await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Add note' })).toBeChecked();
  await page.getByTestId('drawing-layer').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Comment', { exact: true })).toBeFocused();
  await page.keyboard.type('Typed without a mouse');
  await tabTo('button', 'Save note');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toContainText('Typed without a mouse');

  await tabTo('button', 'Delete mark');
  await page.keyboard.press('Enter');
  const confirmation = page.getByRole('dialog');
  if (await confirmation.isVisible()) await confirmation.getByRole('button', { name: 'Delete' }).press('Enter');
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(viewer.paper).toBeVisible();
});

/** Writes a note in a window that is too narrow to show the comments next to the page. */
async function addNoteInNarrowWindow(viewer: Viewer, text: string): Promise<void> {
  const { page } = viewer;
  await viewer.chooseTool('Add note');
  const { x, y } = await viewer.locate(firstPage(), [300, 420]);
  await page.mouse.click(x, y);
  await page.getByLabel('Comment', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByLabel('Comment', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Comments/ }).click();
  await page.getByRole('button', { name: 'Go to mark 1' }).click();
}

test('E14 the keyboard continues where a dialog was opened or a control has gone', async ({ browser }) => {
  const alex = await Person.open(browser, 'Alex');
  const { page, viewer } = alex;
  await alex.register();
  await openPdf(page, SHARED_FILE);
  const share = page.getByRole('button', { name: 'Share', exact: true });
  const dialog = page.getByRole('dialog');

  await share.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(share).toBeFocused();

  await page.getByRole('button', { name: 'Download', exact: true }).press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('radio', { name: 'Annotated PDF' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeFocused();

  await share.press('Enter');
  await dialog.getByRole('button', { name: 'Upload and share' }).press('Enter');
  await page.getByRole('button', { name: 'Dismiss' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

  await viewer.ready();
  await share.press('Enter');
  await dialog.getByRole('button', { name: 'Create invitation link' }).press('Enter');
  await expect(dialog.getByLabel('Invitation link')).toBeFocused();
  await dialog.getByRole('button', { name: 'Revoke' }).press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Unused invitations' })).toBeFocused();
  expect(alex.problems).toEqual([]);
});

test('E14 a phone shows the actions of a long comment, and opening a menu does not widen the page', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  for (const name of [/^Zoom/, /^Color,/]) {
    await page.getByRole('button', { name }).click();
    await expectUsableLayout(page);
    expect(await page.evaluate(() => innerWidth)).toBe(375);
    await page.keyboard.press('Escape');
  }
  await addNoteInNarrowWindow(viewer, 'A comment that is longer than the drawer is high. '.repeat(12));
  for (const name of ['Edit comment', 'Reply', 'Resolve']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  // The page number above the comments stays in place while they scroll. It must not cover what has the focus.
  await page.getByRole('button', { name: 'Go to mark 1' }).evaluate((control: HTMLElement) => {
    const list = [...document.querySelectorAll('aside *')].find((element) => getComputedStyle(element).overflowY === 'auto');
    list?.scrollTo({ top: 24 });
    control.focus({ preventScroll: true });
  });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Change color' })).toBeFocused();
  const coveredBy = await page.getByRole('button', { name: 'Change color' }).evaluate((control) => {
    const { left, top } = control.getBoundingClientRect();
    const above = document.elementFromPoint(left + 4, top + 4);
    return control.contains(above) ? null : above?.textContent;
  });
  expect(coveredBy).toBeNull();
  await context.close();
});

test('E14 comments can be answered at 400% zoom', async ({ page }) => {
  // What is left of a window of 1280 by 900 pixels.
  await page.setViewportSize({ width: 320, height: 225 });
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  await addNoteInNarrowWindow(viewer, 'Readable when enlarged');
  await expectUsableLayout(page);
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await page.keyboard.type('And answered');
  await page.getByRole('button', { name: 'Send reply' }).click();
  await expect(page.getByRole('article').getByText('And answered')).toBeVisible();
});

for (const { name, width, height } of SIZES) {
  test(`E14 text of twice the size stays usable in a ${name} window`, async ({ playwright, baseURL }) => {
    // The font size that people choose in the settings of their browser.
    const browser = await playwright.chromium.launch({ args: ['--blink-settings=defaultFontSize=32'] });
    const page = await browser.newPage({ baseURL, viewport: { width, height } });
    await page.goto('/');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('32px');
    const viewer = await openPdf(page, SHARED_FILE);
    if (width < 900) {
      await addNoteInNarrowWindow(viewer, 'Large');
      await expectUsableLayout(page);
      await page.getByRole('button', { name: 'Close comments' }).click();
    } else {
      await viewer.addNote(firstPage(), [300, 420], 'Large');
      await expectUsableLayout(page);
    }
    await page.getByRole('link', { name: 'Library' }).click();
    await page.getByRole('button', { name: /^Actions for/ }).click();
    await expectUsableLayout(page);
    await browser.close();
  });
}
