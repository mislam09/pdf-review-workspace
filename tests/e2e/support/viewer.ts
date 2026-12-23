import { expect, type Download, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { onText, toDisplayed, type Point, type TextItem } from './geometry';
import { fixturePath, type FixturePage } from './pdf';

export type Tool = 'Select' | 'Highlight text' | 'Highlight area' | 'Add note';
export type Color = 'Yellow' | 'Green' | 'Blue' | 'Pink' | 'Orange';
export type SyncState = 'local' | 'offline' | 'syncing' | 'current' | 'attention' | 'signin';

/** The review page as a person uses it: by names, positions on the paper and visible states. */
export class Viewer {
  readonly paper: Locator;
  readonly status: Locator;
  readonly comments: Locator;
  readonly attention: Locator;

  constructor(readonly page: Page) {
    this.paper = page.getByTestId('pdf-page');
    this.status = page.getByTestId('sync-status');
    this.comments = page.getByRole('complementary', { name: 'Comments' });
    this.attention = page.getByRole('region', { name: 'Changes need attention' });
  }

  async ready(pageNumber?: number): Promise<void> {
    // The page before stays "ready" until the new one takes its place, so the number is checked first.
    if (pageNumber !== undefined) {
      await expect(this.paper).toHaveAttribute('data-page-index', String(pageNumber - 1), { timeout: 20_000 });
    }
    await expect(this.paper).toHaveAttribute('data-render-state', 'ready', { timeout: 20_000 });
  }

  get documentId(): string {
    const id = /#\/doc\/([0-9a-f-]{36})/.exec(this.page.url())?.[1];
    if (!id) throw new Error(`No document is open at ${this.page.url()}`);
    return id;
  }

  async goToPage(pageNumber: number): Promise<void> {
    const field = this.page.getByLabel('Page', { exact: true });
    await field.fill(String(pageNumber));
    await field.press('Enter');
    await this.ready(pageNumber);
  }

  async chooseTool(tool: Tool): Promise<void> {
    await this.page.getByRole('radio', { name: tool }).check({ force: true });
  }

  async chooseColor(color: Color): Promise<void> {
    await this.page.getByRole('radio', { name: color, exact: true }).check({ force: true });
  }

  /** Brings a point of the paper into view and returns its position in the window. */
  async locate(fixture: FixturePage, point: Point): Promise<{ x: number; y: number }> {
    const [across, down] = toDisplayed(fixture, point);
    return this.paper.evaluate(
      (element, [fx, fy]) => {
        const scrollParent = (node: Element): Element => {
          const parent = node.parentElement;
          if (!parent) return document.documentElement;
          return /auto|scroll/.test(getComputedStyle(parent).overflow) ? parent : scrollParent(parent);
        };
        const scroller = scrollParent(element);
        const view = scroller.getBoundingClientRect();
        const before = element.getBoundingClientRect();
        const x = before.left + before.width * fx;
        const y = before.top + before.height * fy;
        if (y < view.top + 24 || y > view.bottom - 24) scroller.scrollTop += y - (view.top + view.height / 2);
        if (x < view.left + 24 || x > view.right - 24) scroller.scrollLeft += x - (view.left + view.width / 2);
        const after = element.getBoundingClientRect();
        return { x: after.left + after.width * fx, y: after.top + after.height * fy };
      },
      [across, down] as const,
    );
  }

  private async drag(fixture: FixturePage, from: Point, to: Point): Promise<void> {
    await this.locate(fixture, to);
    const start = await this.locate(fixture, from);
    const end = await this.locate(fixture, to);
    const { mouse } = this.page;
    await mouse.move(Math.round(start.x), Math.round(start.y));
    await mouse.down();
    await mouse.move(Math.round((start.x + end.x) / 2), Math.round((start.y + end.y) / 2), { steps: 4 });
    await mouse.move(Math.round(end.x), Math.round(end.y), { steps: 4 });
    await mouse.up();
  }

  /** Selects from the first letter of one line to the last letter of another with the highlight tool. */
  async highlight(fixture: FixturePage, first: TextItem, last: TextItem, color: Color = 'Yellow'): Promise<string> {
    await this.chooseTool('Highlight text');
    await this.chooseColor(color);
    return this.newMark(() => this.drag(fixture, onText(first, 0.004), onText(last, 0.996)));
  }

  /** Highlights along a path, resting after the press as an unhurried person does. */
  async highlightAfterPause(fixture: FixturePage, path: readonly Point[]): Promise<string> {
    await this.chooseTool('Highlight text');
    return this.newMark(() => this.dragAfterPause(fixture, path));
  }

  async dragAfterPause(fixture: FixturePage, path: readonly Point[]): Promise<void> {
    const { mouse } = this.page;
    for (const [index, point] of path.entries()) {
      const { x, y } = await this.locate(fixture, point);
      await mouse.move(x, y);
      if (index > 0) continue;
      await mouse.down();
      // After a press of this length browsers may drag the text instead of selecting it.
      await this.page.waitForTimeout(250);
    }
    await mouse.up();
  }

  async drawArea(fixture: FixturePage, from: Point, to: Point, color: Color = 'Yellow'): Promise<string> {
    await this.chooseTool('Highlight area');
    await this.chooseColor(color);
    return this.newMark(() => this.drag(fixture, from, to));
  }

  async addNote(fixture: FixturePage, at: Point, text: string, color: Color = 'Yellow'): Promise<string> {
    await this.chooseTool('Add note');
    await this.chooseColor(color);
    return this.newMark(async () => {
      const { x, y } = await this.locate(fixture, at);
      await this.page.mouse.click(x, y);
      await this.page.getByLabel('Comment', { exact: true }).fill(text);
      await this.page.getByRole('button', { name: 'Save note' }).click();
    });
  }

  /** Runs an action that creates one mark and returns the ID of that mark. */
  private async newMark(action: () => Promise<void>): Promise<string> {
    const marks = this.paper.locator('[data-mark-id]');
    const ids = () => marks.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-mark-id') ?? ''));
    const before = new Set(await ids());
    let created: string | null | undefined;
    await action();
    await expect(async () => {
      // An unsaved note already shows a pin, but only stored marks have a thread. Marks of other
      // people can arrive at the same moment.
      const mine: string[] = [];
      for (const id of await ids()) {
        if (!before.has(id) && (await this.thread(id).getByText(/^(You|\(you\))$/).count()) > 0) mine.push(id);
      }
      expect(mine).toHaveLength(1);
      created = mine[0];
    }).toPass({ timeout: 10_000 });
    await this.chooseTool('Select');
    return created as string;
  }

  mark(id: string): Locator {
    return this.paper.locator(`[data-mark-id="${id}"]`);
  }

  /** The colored shape of a highlight or area, measured in user space of the page. */
  async tintBox(id: string): Promise<{ left: number; top: number; right: number; bottom: number }> {
    return this.paper.locator(`[data-tint-for="${id}"]`).evaluate((tint) => {
      const shape = tint.getBoundingClientRect();
      const paper = (tint.closest('[data-testid="pdf-page"]') as Element).getBoundingClientRect();
      return {
        left: (shape.left - paper.left) / paper.width,
        top: (shape.top - paper.top) / paper.height,
        right: (shape.right - paper.left) / paper.width,
        bottom: (shape.bottom - paper.top) / paper.height,
      };
    });
  }

  thread(id: string): Locator {
    return this.page.locator(`article[data-thread-id="${id}"]`);
  }

  async openThread(id: string): Promise<Locator> {
    const thread = this.thread(id);
    await thread.click({ position: { x: 12, y: 12 } });
    return thread;
  }

  async comment(id: string, text: string): Promise<void> {
    const thread = await this.openThread(id);
    await thread.getByRole('button', { name: /^(Add|Edit) comment$/ }).click();
    await thread.getByLabel('Comment', { exact: true }).fill(text);
    await thread.getByRole('button', { name: 'Save', exact: true }).click();
    // The form closes once the text is stored on the device.
    await expect(thread.getByRole('textbox')).toHaveCount(0);
    await expect(thread.getByText(text, { exact: true })).toBeVisible();
  }

  async reply(id: string, text: string): Promise<void> {
    const thread = await this.openThread(id);
    await thread.getByRole('button', { name: 'Reply', exact: true }).click();
    await thread.getByRole('textbox', { name: 'Reply' }).fill(text);
    await thread.getByRole('button', { name: 'Send reply' }).click();
    await expect(thread.getByRole('textbox')).toHaveCount(0);
    await expect(thread.getByText(text, { exact: true })).toBeVisible();
  }

  /** `asks` is what the question says. There is one only where the work of other people or replies would be lost. */
  async deleteMark(id: string, { asks }: { asks?: RegExp } = {}): Promise<void> {
    const thread = await this.openThread(id);
    await thread.getByRole('button', { name: 'Delete mark' }).click();
    if (asks) await this.page.getByRole('dialog', { description: asks }).getByRole('button', { name: 'Delete mark' }).click();
    await expect(this.thread(id)).toHaveCount(0);
  }

  async expectState(state: SyncState, timeout = 20_000): Promise<void> {
    await expect(this.status).toHaveAttribute('data-state', state, { timeout });
  }

  async search(text: string): Promise<void> {
    await this.page.getByRole('searchbox', { name: 'Search in document' }).fill(text);
  }

  async downloadOriginal(): Promise<{ name: string; bytes: Uint8Array }> {
    await this.page.getByRole('button', { name: 'Download', exact: true }).click();
    return saved(this.page, () => this.page.getByRole('menuitem', { name: 'Download original' }).click());
  }

  async exportAs(format: 'Annotated PDF' | 'Review bundle (ZIP)'): Promise<{ name: string; bytes: Uint8Array }> {
    await this.page.getByRole('button', { name: 'Download', exact: true }).click();
    await this.page.getByRole('menuitem', { name: 'Export review' }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Export review' });
    await dialog.getByRole('radio', { name: format }).check();
    return saved(this.page, () => dialog.getByRole('button', { name: 'Export', exact: true }).click());
  }
}

/** Waits for a real browser download and reads the saved file. */
export async function saved(page: Page, action: () => Promise<void>): Promise<{ name: string; bytes: Uint8Array }> {
  const [download] = await Promise.all([page.waitForEvent('download') as Promise<Download>, action()]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

/** Imports a file from the library page and waits until its first page is shown. */
export async function openPdf(page: Page, file: string | { name: string; buffer: Buffer }): Promise<Viewer> {
  const input = typeof file === 'string' ? fixturePath(file) : { ...file, mimeType: 'application/pdf' };
  await page.getByTestId('file-input').setInputFiles(input);
  const viewer = new Viewer(page);
  await viewer.ready(1);
  return viewer;
}
