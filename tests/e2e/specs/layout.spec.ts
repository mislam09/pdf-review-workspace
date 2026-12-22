import { expect, test, type Page } from '@playwright/test';
import { Person } from '../support/people';
import { firstPage, SHARED_FILE } from '../support/scenario';
import { openPdf } from '../support/viewer';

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
