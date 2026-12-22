// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { RegisterSWOptions } from 'vite-plugin-pwa/types';
import { ServicesContext, type AppServices } from '../../src/app/services';
import type { ConnectionProblem } from '../../src/storage/db';
import { ProfileStore } from '../../src/storage/profileStore';
import { openTestDb } from '../sync/support/fixtures';

const registration = vi.hoisted(() => ({ options: null as RegisterSWOptions | null, activate: vi.fn(async () => undefined) }));
vi.mock('virtual:pwa-register', () => ({
  registerSW: (options: RegisterSWOptions) => {
    registration.options = options;
    return registration.activate;
  },
}));

/** The part of navigator.serviceWorker that is used, with a worker that becomes ready on demand. */
function installServiceWorker() {
  let becomeReady = (): void => undefined;
  const container = Object.assign(new EventTarget(), {
    ready: new Promise<void>((resolve) => (becomeReady = resolve)),
    controller: null,
    getRegistration: async () => ({ waiting: {} }),
  });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  onTestFinished(() => void Reflect.deleteProperty(navigator, 'serviceWorker'));
  return { becomeReady: () => becomeReady(), takeOver: () => container.dispatchEvent(new Event('controllerchange')) };
}

/** The modules keep their state for the lifetime of a tab, so every test loads them anew. */
async function openNotices() {
  const { startOfflineSupport, useOfflineSupport } = await import('../../src/app/offlineSupport');
  const { AppNotices } = await import('../../src/app/AppNotices');
  const contexts = await import('../../src/app/services');
  const db = await openTestDb();
  const listeners = new Set<(problem: ConnectionProblem) => void>();
  vi.spyOn(db, 'onConnectionProblem').mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const services: AppServices = { db, local: ProfileStore.local(db), online: null };
  const Context = contexts.ServicesContext as typeof ServicesContext;
  function Offline() {
    return <p>{useOfflineSupport().worksOffline ? 'works offline' : 'needs a connection'}</p>;
  }
  render(
    <Context value={services}>
      <Offline />
      <AppNotices />
    </Context>,
  );
  onTestFinished(cleanup);
  return { startOfflineSupport, report: (problem: ConnectionProblem) => listeners.forEach((listener) => listener(problem)) };
}

beforeEach(() => {
  vi.resetModules();
  registration.options = null;
  registration.activate.mockClear();
});

describe('offline support', () => {
  it('claims to work offline only once the worker is active', async () => {
    const worker = installServiceWorker();
    const { startOfflineSupport } = await openNotices();
    startOfflineSupport();
    await act(async () => undefined);
    expect(screen.getByText('needs a connection')).toBeTruthy();
    worker.becomeReady();
    await screen.findByText('works offline');
  });

  it('offers a new version and activates it only when asked', async () => {
    installServiceWorker();
    const { startOfflineSupport } = await openNotices();
    startOfflineSupport();
    act(() => registration.options?.onNeedRefresh?.());
    await screen.findByText(/^A new version is ready/);
    expect(registration.activate).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(registration.activate).toHaveBeenCalledOnce();
  });

  it('can be postponed', async () => {
    installServiceWorker();
    const { startOfflineSupport } = await openNotices();
    startOfflineSupport();
    act(() => registration.options?.onNeedRefresh?.());
    await userEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByText(/^A new version is ready/)).toBeNull();
    expect(registration.activate).not.toHaveBeenCalled();
  });

  it('warns, even after "Later", once another tab has switched to the new version', async () => {
    const worker = installServiceWorker();
    const { startOfflineSupport } = await openNotices();
    startOfflineSupport();
    act(() => void worker.takeOver());
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();

    act(() => registration.options?.onNeedRefresh?.());
    await userEvent.click(await screen.findByRole('button', { name: 'Later' }));
    act(() => void worker.takeOver());
    await screen.findByText(/^Another tab switched to a new version/);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});

describe('a lost connection to the database', () => {
  it('warns that nothing would be saved', async () => {
    const { report } = await openNotices();
    act(() => report('newer_version'));
    expect(screen.getByRole('alert').textContent).toMatch(/updated in another tab.*Nothing you change now would be saved/);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});
