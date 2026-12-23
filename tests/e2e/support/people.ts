import { randomBytes } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { DirectApi } from './api';
import { APP_URL } from './environment';
import { Viewer } from './viewer';

export const PASSWORD = 'correct horse battery staple';

/** One person at one browser. Contexts share nothing, like separate devices. */
export class Person {
  readonly api: DirectApi;
  readonly viewer: Viewer;
  /** Console errors, uncaught exceptions and policy violations of all pages since the start. */
  readonly problems: string[] = [];

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    readonly displayName: string,
    readonly username: string,
  ) {
    this.api = new DirectApi(context.request);
    this.viewer = new Viewer(page);
    page.on('pageerror', (error) => this.problems.push(error.message));
    page.on('console', (message) => {
      // The browser itself reports every failed request here, and many tests cause some on purpose.
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        this.problems.push(message.text());
      }
    });
  }

  static async open(browser: Browser, displayName: string, options: { url?: string; username?: string } = {}): Promise<Person> {
    const context = await browser.newContext({ baseURL: options.url ?? APP_URL, acceptDownloads: true });
    await context.addInitScript(() => {
      // The browser itself says nothing about an attempt whose failure the code expects.
      addEventListener('securitypolicyviolation', ({ violatedDirective, blockedURI }) => {
        console.error(`Content-Security-Policy: ${violatedDirective} blocked ${blockedURI}`);
      });
    });
    const page = await context.newPage();
    const username = options.username ?? `${displayName.toLowerCase()}-${randomBytes(4).toString('hex')}`;
    const person = new Person(context, page, displayName, username);
    await page.goto('/');
    return person;
  }

  private async fillAccountDialog(title: 'Sign in' | 'Create account'): Promise<void> {
    const dialog = this.page.getByRole('dialog', { name: title });
    await dialog.getByLabel('Username').fill(this.username);
    if (title === 'Create account') await dialog.getByLabel('Display name').fill(this.displayName);
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByRole('button', { name: title, exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  /** Creates an account in the dialog that is already open, or after opening it from the library. */
  async register(): Promise<void> {
    if (!(await this.page.getByRole('dialog').isVisible())) {
      await this.page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
    }
    const signIn = this.page.getByRole('dialog', { name: 'Sign in' });
    if (await signIn.isVisible()) await signIn.getByRole('button', { name: 'Create account' }).click();
    await this.fillAccountDialog('Create account');
  }

  async signIn(): Promise<void> {
    if (!(await this.page.getByRole('dialog').isVisible())) {
      await this.page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
    }
    await this.fillAccountDialog('Sign in');
  }

  /** Signs out in the account menu. Changes that were not sent yet would need another decision. */
  async signOut(): Promise<void> {
    await this.page.getByRole('button', { name: this.displayName, exact: true }).click();
    await this.page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(this.page.getByRole('button', { name: this.displayName, exact: true })).toHaveCount(0);
    await expect(this.page.getByRole('dialog')).toHaveCount(0);
  }

  /** Publishes the open local document. The account must be signed in. */
  async publish(): Promise<string> {
    const localId = this.viewer.documentId;
    await this.page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Share document' });
    await dialog.getByRole('button', { name: 'Upload and share' }).click();
    await this.page.waitForURL((url) => url.hash.startsWith('#/doc/') && !url.hash.includes(localId), { timeout: 30_000 });
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    await this.viewer.ready();
    await this.viewer.expectState('current');
    return this.viewer.documentId;
  }

  async invite(role: 'Reviewer' | 'Viewer'): Promise<string> {
    await this.page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Share document' });
    await dialog.getByLabel('Role').selectOption(role);
    await dialog.getByRole('button', { name: 'Create invitation link' }).click();
    const link = await dialog.getByLabel('Invitation link').inputValue();
    await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    return link;
  }

  /** Follows an invitation link while signed in, and waits for the document. */
  async accept(link: string): Promise<void> {
    await this.page.goto(link);
    await this.page.getByRole('button', { name: 'Accept invitation' }).click();
    await this.viewer.ready(1);
    await this.viewer.expectState('current');
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** The installed application is only offline-capable once its service worker controls the page. */
export async function waitForServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return;
    await new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }),
    );
  });
}
