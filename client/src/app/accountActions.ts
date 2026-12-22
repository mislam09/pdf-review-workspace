import { createContext, use } from 'react';

export type AccountDialogMode = 'sign-in' | 'create';

/** Opens the account dialogs from anywhere in the application. */
export interface AccountActions {
  signIn(mode?: AccountDialogMode): void;
  signOut(): void;
  readonly isSigningOut: boolean;
}

/** Null in the local edition, which has no accounts. */
export const AccountActionsContext = createContext<AccountActions | null>(null);

export function useAccountActions(): AccountActions | null {
  return use(AccountActionsContext);
}
