import { cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { onTestFinished } from 'vitest';
import { App } from '../../../src/app/App';
import * as onlineComponents from '../../../src/app/onlineComponents';
import { ServicesContext } from '../../../src/app/services';
import type { ReviewDb } from '../../../src/storage/db';
import { ProfileStore } from '../../../src/storage/profileStore';
import type { DocumentRecord } from '../../../src/storage/records';
import { FakeBrowser } from '../../sync/support/fakeBrowser';
import type { FakeServer, ServerUser } from '../../sync/support/fakeServer';
import { openTestDb } from '../../sync/support/fixtures';
import { SharedByTabs, Tab } from '../../sync/support/tab';
import { installBrowserFeatures } from './browserFeatures';

await installBrowserFeatures();

/** Goes to an address the way a typed one would, before or while the application is open. */
export function visit(hash: string): void {
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** The full edition in one browser: real storage and synchronization, and a server in memory. */
export class TestBrowser {
  private constructor(
    readonly db: ReviewDb,
    readonly network: FakeBrowser,
    readonly tabs: SharedByTabs,
    readonly local: ProfileStore,
  ) {}

  static async create(server: FakeServer, user?: ServerUser): Promise<TestBrowser> {
    const db = await openTestDb();
    const network = new FakeBrowser(server, user);
    return new TestBrowser(db, network, new SharedByTabs(db, network), ProfileStore.local(db));
  }

  /** Another tab without a user interface. */
  async openTab(): Promise<Tab> {
    const tab = new Tab(this.tabs, { live: true });
    await tab.services.start();
    return tab;
  }

  /** A tab showing the application at `hash`. */
  async openApp(hash = '#/'): Promise<Tab> {
    const tab = await this.openTab();
    visit(hash);
    render(
      <StrictMode>
        <ServicesContext value={{ db: this.db, local: this.local, online: tab.services }}>
          <App onlineUi={onlineComponents} />
        </ServicesContext>
      </StrictMode>,
    );
    onTestFinished(cleanup);
    return tab;
  }
}

/** The local edition, which has neither the server's services nor the components for them. */
export async function openLocalEdition(hash = '#/'): Promise<ProfileStore> {
  const db = await openTestDb();
  const local = ProfileStore.local(db);
  visit(hash);
  render(
    <StrictMode>
      <ServicesContext value={{ db, local, online: null }}>
        <App onlineUi={null} />
      </ServicesContext>
    </StrictMode>,
  );
  onTestFinished(cleanup);
  return local;
}

export function addLocalDocument(local: ProfileStore, title = 'Site plan'): Promise<DocumentRecord> {
  const file = new Blob([`%PDF-1.7 ${title}`], { type: 'application/pdf' });
  return local.importDocument({ file, originalName: `${title}.pdf`, pageCount: 12 });
}

/** Publishes a local document from `tab` and returns the ID it has on the server. */
export async function publish(tab: Tab, documentId: string): Promise<string> {
  const outcome = await tab.services.publisher.publish(documentId);
  if (outcome.status !== 'published') throw new Error('The upload was cancelled');
  return outcome.documentId;
}

export const user = userEvent.setup();
