// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SyncStatusPanel } from '../../src/review/SyncStatusPanel';
import type { SyncStatus } from '../../src/sync/status';

afterEach(cleanup);

const STATUS = { detail: '', pendingCount: 0, nextRetryAt: null };
const SYNCHRONIZING: SyncStatus = { ...STATUS, state: 'syncing', label: 'Synchronizing' };
const UP_TO_DATE: SyncStatus = { ...STATUS, state: 'current', label: 'Up to date' };
const OFFLINE: SyncStatus = { ...STATUS, state: 'offline', label: 'Offline' };
const panel = (status: SyncStatus) => <SyncStatusPanel status={status} onRetry={null} onSignIn={null} onShowAttention={null} />;

describe('SyncStatusPanel', () => {
  it('shows every state, but reads out only trouble and its end', () => {
    const { rerender } = render(panel(SYNCHRONIZING));
    const readOut = [UP_TO_DATE, SYNCHRONIZING, UP_TO_DATE, OFFLINE, SYNCHRONIZING, UP_TO_DATE, SYNCHRONIZING].map((status) => {
      rerender(panel(status));
      expect(screen.getByRole('button', { name: status.label })).toBeDefined();
      return screen.getByRole('status').textContent;
    });
    expect(readOut).toEqual(['', '', '', 'Offline', 'Offline', 'Up to date', 'Up to date']);
  });
});
