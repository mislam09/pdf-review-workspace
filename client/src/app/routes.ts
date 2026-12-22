import { useMemo, useSyncExternalStore } from 'react';

/**
 * Routes live in the URL fragment. That works from any base path without server support, and
 * an invitation token in a fragment is never sent to a server as part of an address.
 */
export type Route =
  | { readonly name: 'library' }
  | { readonly name: 'document'; readonly documentId: string }
  /** The token is null once it has been taken out of the address. */
  | { readonly name: 'invitation'; readonly token: string | null }
  | { readonly name: 'unknown' };

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#?\/?/, '').split('/');
  const [section = '', value = ''] = parts;
  if (section === '' && parts.length === 1) return { name: 'library' };
  if (parts.length === 2 && section === 'doc' && /^[0-9a-f-]{36}$/.test(value)) {
    return { name: 'document', documentId: value };
  }
  // A link copied out of a sentence may bring a period, a quotation mark or a space along.
  if (section === 'invite') return { name: 'invitation', token: /[\w-]+/.exec(value)?.[0] ?? null };
  return { name: 'unknown' };
}

export const libraryHref = '#/';
export const documentHref = (documentId: string): string => `#/doc/${documentId}`;

/** `replace` leaves no entry in the history, for addresses that must not be returned to. */
export function navigate(href: string, options: { readonly replace?: boolean } = {}): void {
  if (options.replace) location.replace(href);
  else location.hash = href;
}

/**
 * Takes an invitation token out of the address bar and this tab's history. Anyone who sees
 * the address, or presses Back on a shared computer, could otherwise use the invitation.
 */
export function hideInvitationToken(): void {
  if (location.hash === '#/invite') return;
  history.replaceState(history.state, '', '#/invite');
  // replaceState does not announce the change by itself.
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return useMemo(() => parseRoute(hash), [hash]);
}
