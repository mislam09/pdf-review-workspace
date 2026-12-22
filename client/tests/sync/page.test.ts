// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { browserPage, type PageEvent } from '../../src/sync/page';

it('translates browser events until it is unsubscribed', () => {
  const page = browserPage();
  expect(page.isOnline()).toBe(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const events: PageEvent[] = [];
  const unsubscribe = page.subscribe((event) => events.push(event));
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('focus'));
  expect(page.isVisible()).toBe(false);
  document.dispatchEvent(new Event('visibilitychange'));
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(page.isVisible()).toBe(true);
  expect(events).toEqual(['offline', 'online', 'focus', 'hidden', 'visible']);
  unsubscribe();
  window.dispatchEvent(new Event('focus'));
  expect(events).toHaveLength(5);
});
