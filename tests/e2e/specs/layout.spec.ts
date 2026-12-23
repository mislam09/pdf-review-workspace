import { expect, test, type Locator, type Page } from '@playwright/test';
import { Person } from '../support/people';
import { firstPage, SHARED_FILE } from '../support/scenario';
import { clientReview } from '../support/storage';
import { openPdf, Viewer } from '../support/viewer';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'small laptop', width: 1024, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 375, height: 740 },
  { name: 'small phone', width: 360, height: 640 },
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
      // The whole option belongs to a radio button. Links are as high as their line of text.
      const target = (control.closest('label') ?? control).getBoundingClientRect();
      if (!control.matches('a') && Math.min(target.width, target.height) < 24) found.push(`"${name}" is only ${target.width} by ${target.height}`);
    }
    // Controls that are higher than their bar cover what is above or below it.
    for (const bar of document.querySelectorAll('header, [aria-label="Toolbar"], [aria-label="Marking tools"]')) {
      const { top, bottom } = bar.getBoundingClientRect();
      for (const control of bar.querySelectorAll('button')) {
        const box = control.getBoundingClientRect();
        const isInPanel = control.parentElement?.closest('[aria-expanded] + *') != null;
        if (!isInPanel && box.height > 0 && (box.top < top - 1 || box.bottom > bottom + 1)) found.push(`"${control.textContent}" is higher than its bar`);
      }
    }
    for (const fact of document.querySelectorAll('[data-document-id] :is(span, small, time)')) {
      if (fact.scrollWidth > fact.clientWidth + 1 && getComputedStyle(fact).display !== 'inline') found.push(`"${fact.textContent}" is cut off`);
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
  /** Presses Tab until this element has the focus, and expects to see on the way where the focus is. */
  const tabTo = async (target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') => {
    for (let presses = 0; presses < 80; presses += 1) {
      await page.keyboard.press(key);
      const focused = await page.evaluate(describeFocus);
      expect(focused.isShown, `focus on ${focused.name} can be seen`).toBe(true);
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    throw new Error(`Tab never reached ${target}`);
  };
  await tabTo(page.getByRole('radio', { name: 'Select' }));
  for (let steps = 0; steps < 3; steps += 1) await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Add note' })).toBeChecked();
  await tabTo(page.getByTestId('drawing-layer'));
  await page.keyboard.press('PageDown');
  await viewer.ready();
  await expect(page.getByTestId('drawing-layer')).toHaveAccessibleName(/^Page 2/);
  // The layer went away with its page. Enter leads to the new one and does not place anything yet.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('drawing-layer')).toBeFocused();
  await expect(page.getByTestId('crosshair')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('crosshair')).toBeVisible();
  await expect(page.getByLabel('Comment', { exact: true })).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Comment', { exact: true })).toBeFocused();
  await page.keyboard.type('Typed without a mouse');
  await tabTo(page.getByRole('button', { name: 'Save note' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toContainText('Typed without a mouse');

  await tabTo(page.getByRole('button', { name: 'Reply', exact: true }));
  await page.keyboard.press('Enter');
  await page.keyboard.type('Answered without a mouse');
  await tabTo(page.getByRole('button', { name: 'Send reply' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Delete reply' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reply', exact: true })).toBeFocused();
  await tabTo(page.getByRole('button', { name: 'Delete mark' }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  // The reply would be lost as well, so there is a question.
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancel' })).toBeFocused();
  await tabTo(page.getByRole('dialog').getByRole('button', { name: 'Delete mark' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(viewer.paper).toBeVisible();
});

/** This share of the keyboard crosshair is in view, and shows through a hint that covers it. */
async function expectInSight(page: Page, ratio: number): Promise<void> {
  const crosshair = page.getByTestId('crosshair');
  const hint = page.getByText('Keyboard: Enter until').locator('xpath=ancestor::div[1]');
  await expect(crosshair).toBeInViewport({ ratio });
  await expect.poll(async () => {
    const [cross, box] = await Promise.all([crosshair.boundingBox(), hint.boundingBox()]);
    if (!cross || !box) return 'missing';
    const isApart = cross.y + cross.height <= box.y || cross.x + cross.width <= box.x || cross.x >= box.x + box.width;
    const opacity = await hint.evaluate((element) => {
      let least = 1;
      for (let around: Element | null = element; around; around = around.parentElement) {
        least = Math.min(least, Number(getComputedStyle(around).opacity));
      }
      return least;
    });
    // The hint fades only as long as it has to, and never vanishes, because messages can have buttons.
    const isRight = isApart ? opacity === 1 : opacity > 0 && opacity < 0.5;
    return isRight ? 'in sight' : `apart ${isApart}, opacity ${opacity}`;
  }).toBe('in sight');
}

for (const { name, width, height, zoomIn = 0, fontSize = 16 } of [
  { name: 'a low window', width: 1366, height: 650 },
  { name: 'a small window', width: 800, height: 600 },
  { name: 'a large zoom', width: 1440, height: 900, zoomIn: 4 },
  { name: 'a small window with text of twice the size', width: 640, height: 400, fontSize: 32 },
  { name: 'a tiny window with large text', width: 320, height: 256, fontSize: 24 },
]) {
  test(`E14 the keyboard crosshair is in sight wherever it goes in ${name}`, async ({ playwright, baseURL }) => {
    const browser = await playwright.chromium.launch({ args: [`--blink-settings=defaultFontSize=${fontSize}`] });
    const page = await browser.newPage({ baseURL, viewport: { width, height } });
    await page.goto('/');
    await openPdf(page, SHARED_FILE);
    for (let steps = 0; steps < zoomIn; steps += 1) await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('radio', { name: 'Select' }).focus();
    for (let steps = 0; steps < 3; steps += 1) await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Add note' })).toBeChecked();
    // Whoever also chooses a color goes on to the page from there. Narrow windows have them in a panel.
    const isNarrow = width < 900;
    await page.keyboard.press('Tab');
    if (isNarrow) await page.keyboard.press('Enter');
    if (isNarrow) await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Green' })).toBeChecked();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('drawing-layer')).toBeFocused();
    await expect(page.getByRole('radio', { name: 'Green' })).toHaveCount(isNarrow ? 0 : 1);

    await page.keyboard.press('Enter');
    await expectInSight(page, 1);
    const paper = await page.getByTestId('pdf-page').boundingBox();
    const steps = Math.ceil(Math.max(paper?.width ?? 0, paper?.height ?? 0) / 10) + 1;
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
      for (let step = 0; step < steps; step += 1) await page.keyboard.press(key);
      // In a corner of the page, three quarters of it lie outside.
      await expectInSight(page, 0.2);
    }
    await page.setViewportSize({ width, height: height + 90 });
    await expectInSight(page, 0.2);
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Comment', { exact: true })).toBeFocused();
    await browser.close();
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`E14 the view keeps up with an arrow key that is held down, reduced motion: ${reducedMotion}`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1366, height: 650 });
    await page.goto('/');
    await openPdf(page, SHARED_FILE);
    for (let steps = 0; steps < 4; steps += 1) await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('radio', { name: 'Highlight area' }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    /** After a pause, the browser hands over all the steps at once, without drawing the page in between. */
    const hold = (key: string, steps: number) => page.getByTestId('drawing-layer').evaluate(async (layer, held) => {
      const { port1, port2 } = new MessageChannel();
      for (let step = 0; step < held.steps; step += 1) {
        layer.dispatchEvent(new KeyboardEvent('keydown', { key: held.key, bubbles: true, cancelable: true, repeat: step > 0 }));
        await new Promise((resolve) => {
          port1.onmessage = resolve;
          port2.postMessage(null);
        });
      }
    }, { key, steps });
    const place = async () => (await page.getByTestId('crosshair').boundingBox())?.y ?? NaN;
    const paperTop = async () => (await page.getByTestId('pdf-page').boundingBox())?.y ?? NaN;
    const start = (await place()) - (await paperTop());
    for (const [key, steps, expected] of [['ArrowDown', 80, 800], ['ArrowUp', 140, -600]] as const) {
      await hold(key, steps);
      expect(problems).toEqual([]);
      await expectInSight(page, 1);
      expect((await place()) - (await paperTop()) - start).toBeCloseTo(expected, 0);
    }
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`E14 zooming keeps the place on the page, reduced motion: ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1366, height: 650 });
    await page.goto('/');
    await openPdf(page, SHARED_FILE);
    const view = page.getByLabel('Page view');
    const place = () => view.evaluate((element) => element.scrollTop / (element.scrollHeight - element.clientHeight));
    await view.evaluate((element) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * 0.6; });
    await expect.poll(place).toBeCloseTo(0.6, 2);
    for (const name of ['Zoom in', 'Zoom in', 'Zoom out', 'Fit width']) {
      const width = (await page.getByTestId('pdf-page').boundingBox())?.width;
      await page.getByRole('button', { name }).click();
      await expect.poll(async () => (await page.getByTestId('pdf-page').boundingBox())?.width).not.toBe(width);
      await expect.poll(place).toBeCloseTo(0.6, 1);
    }
  });
}

test('E14 a tap never presses a button that cannot be seen', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 800, height: 600 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto('/');
  await openPdf(page, SHARED_FILE);
  await page.getByRole('radio', { name: 'Add note' }).focus();
  await page.keyboard.press('Space');
  for (let presses = 0; presses < 3; presses += 1) await page.keyboard.press('Enter');
  await page.keyboard.type('Not saved yet');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Unsaved text was discarded.')).toBeVisible();
  await page.getByRole('radio', { name: 'Highlight area' }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const [close, message] = [page.getByRole('button', { name: 'Close message' }), page.getByText('Unsaved text was discarded.')];
  for (let step = 0; step < 90; step += 1) await page.keyboard.press('ArrowDown');
  const isCovered = await page.getByTestId('crosshair').evaluate((cross) => cross.getBoundingClientRect().bottom > innerHeight - 160);
  expect(isCovered).toBe(true);
  const least = await message.evaluate((element) => {
    let opacity = 1;
    for (let around: Element | null = element; around; around = around.parentElement) {
      opacity = Math.min(opacity, Number(getComputedStyle(around).opacity));
    }
    return opacity;
  });
  expect(least).toBeGreaterThan(0.2);
  // What looks like a button is one, and what looks like the page is the page.
  const box = await close.boundingBox();
  if (!box) throw new Error('The button is expected');
  await page.touchscreen.tap(box.x - 40, box.y - 40);
  await expect(message).toBeVisible();
  await page.getByRole('button', { name: 'Restore text' }).tap();
  await expect(page.getByLabel('Comment', { exact: true })).toHaveValue('Not saved yet');
  await context.close();
});

test('E14 the pointer marks the right spot while the keyboard crosshair is shown', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 650 });
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  await page.getByRole('radio', { name: 'Highlight area' }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  for (let step = 0; step < 70; step += 1) await page.keyboard.press('ArrowDown');
  const before = await viewer.paper.boundingBox();
  if (!before) throw new Error('The page is expected');
  // A page that moves between pressing and releasing the button would change the area.
  const from = { x: before.x + 300, y: before.y + before.height - 300 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('article')).toHaveCount(1);
  expect(await viewer.paper.boundingBox()).toEqual(before);
  const [area] = (await clientReview(page, viewer.documentId)).marks;
  const scale = before.width / 612;
  const expected = [from.x, from.y, from.x + 90, from.y + 60].map((value, index) =>
    index % 2 === 0 ? (value - before.x) / scale : 792 - (value - before.y) / scale);
  const [left, top, , , right, bottom] = (area?.geometry as { quad: number[] }).quad;
  [left, top, right, bottom].forEach((value, index) => expect(value).toBeCloseTo(expected[index] ?? NaN, 0));
});

/** The element with the focus, and whether something in the accent color shows that it has it. */
function describeFocus(): { name: string; isShown: boolean } {
  const element = document.activeElement ?? document.body;
  const sample = document.body.appendChild(document.createElement('i'));
  sample.style.color = 'var(--accent)';
  const accent = getComputedStyle(sample).color;
  sample.remove();
  // The option around a radio button and the box around the search field show it for the control in them.
  const around = [element, element.parentElement, element.parentElement?.parentElement].filter((shown) => shown != null);
  const isShown =
    around.map((shown) => getComputedStyle(shown)).some(({ outlineStyle, outlineColor, boxShadow }) =>
      (outlineStyle !== 'none' && outlineColor === accent) || boxShadow.includes(accent)) ||
    // A mark on the page is a drawing, which shows it with a frame.
    [...element.querySelectorAll('polygon, circle')].some((frame) => getComputedStyle(frame).stroke === accent);
  return { name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName, isShown };
}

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
  await page.setViewportSize({ width: 360, height: 640 });
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send reply' })).toBeInViewport({ ratio: 0.95 });
  // One row for all the tools and the button for the comments.
  expect((await page.getByRole('region', { name: 'Marking tools' }).boundingBox())?.height).toBeLessThan(60);
  await context.close();
});

test('E14 an area and a note can be made by touch', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const touch = await context.newCDPSession(page);
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  const saved = async () => (await clientReview(page, viewer.documentId)).marks.map(({ kind, geometry }) => ({ kind, geometry }));
  const near = (value: number) => expect.closeTo(value, 0);

  await page.getByRole('radio', { name: 'Highlight area' }).tap();
  const [from, to] = [await viewer.locate(firstPage(), [120, 560]), await viewer.locate(firstPage(), [320, 440])];
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', from);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await send('touchMove', { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
  }
  await send('touchEnd');
  await expect.poll(saved).toHaveLength(1);

  // Chromium on Linux ignores a tap within about 0.3 seconds of a swipe. A person taps again.
  const note = page.getByRole('radio', { name: 'Add note' });
  await expect(async () => {
    await note.tap();
    await expect(note).toBeChecked({ timeout: 500 });
  }).toPass();
  const spot = await viewer.locate(firstPage(), [300, 300]);
  await page.touchscreen.tap(spot.x, spot.y);
  await page.getByLabel('Comment', { exact: true }).fill('Placed with a finger');
  await page.getByRole('button', { name: 'Save note' }).tap();
  await expect.poll(saved).toHaveLength(2);
  expect(await saved()).toEqual(
    expect.arrayContaining([
      { kind: 'area', geometry: { quad: [120, 560, 320, 560, 320, 440, 120, 440].map(near) } },
      { kind: 'note', geometry: { point: [300, 300].map(near) } },
    ]),
  );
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

  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  // The text scrolls in most of the window, not in what is left between a title and buttons that stay.
  const room = await page.getByLabel('Title').evaluate((field) => {
    let around = field.parentElement;
    while (around && getComputedStyle(around).overflowY !== 'auto') around = around.parentElement;
    return around?.clientHeight;
  });
  expect(room).toBeGreaterThan(180);
});

test('E14 a note can be saved in the low window of a phone on its side', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 });
  await page.goto('/');
  const viewer = await openPdf(page, SHARED_FILE);
  await addNoteInNarrowWindow(viewer, 'A note that is long enough for several lines in its field. '.repeat(4));
  await expect(page.getByRole('article')).toContainText('A note that is long enough');
});

for (const { name, width, height } of [...SIZES, { name: 'narrow tablet', width: 600, height: 900 }]) {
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
