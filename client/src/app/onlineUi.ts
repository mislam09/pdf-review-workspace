import { createContext, use } from 'react';
import type * as onlineComponents from './onlineComponents';

export type OnlineUi = typeof onlineComponents;

/**
 * Screens and dialogs that need a server; null in the local edition. They are loaded in one
 * piece before the first render, because a dialog that has to be fetched when it is opened
 * could fail to appear on a bad connection.
 */
export const OnlineUiContext = createContext<OnlineUi | null>(null);

export function useOnlineUi(): OnlineUi | null {
  return use(OnlineUiContext);
}

export async function loadOnlineUi(): Promise<OnlineUi | null> {
  // The build replaces this constant, so the local edition contains none of these components.
  return __LOCAL_EDITION__ ? null : import('./onlineComponents');
}
