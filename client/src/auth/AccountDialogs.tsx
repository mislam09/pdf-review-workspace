import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { AccountActionsContext, type AccountActions, type AccountDialogMode } from '../app/accountActions';
import { useServices } from '../app/services';
import { AccountDialog } from './AccountDialog';
import type { OnlineServices } from './onlineServices';
import { describeSignOutFailure, SignOutDialog, type SignOutObstacle } from './SignOutDialog';

/** Gives everything below it the means to open the account dialogs, and shows them. */
export function AccountDialogs({ children }: { readonly children: ReactNode }) {
  const { online } = useServices();
  if (!online) throw new Error('Accounts exist only in the full edition');
  return <Dialogs online={online}>{children}</Dialogs>;
}

function Dialogs({ online, children }: { readonly online: OnlineServices; readonly children: ReactNode }) {
  const [signInMode, setSignInMode] = useState<AccountDialogMode | null>(null);
  const { isSigningOut, obstacle, signOut, stay } = useSignOut(online);

  const actions = useMemo<AccountActions>(
    () => ({ signIn: (mode = 'sign-in') => setSignInMode(mode), signOut: () => void signOut(), isSigningOut }),
    [signOut, isSigningOut],
  );

  return (
    <AccountActionsContext value={actions}>
      {children}
      {signInMode && <AccountDialog session={online.session} initialMode={signInMode} onClose={() => setSignInMode(null)} />}
      {obstacle && (
        <SignOutDialog
          obstacle={obstacle}
          store={online.session.account?.store ?? null}
          isSigningOut={isSigningOut}
          onSignOut={(discardUnsynchronized) => void signOut({ discardUnsynchronized })}
          onClose={stay}
        />
      )}
    </AccountActionsContext>
  );
}

/** Signs out at once when nothing would be lost, and otherwise reports what is in the way. */
function useSignOut({ session }: OnlineServices) {
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [obstacle, setObstacle] = useState<SignOutObstacle | null>(null);
  const signOut = useCallback(
    async (options: { readonly discardUnsynchronized?: boolean } = {}): Promise<void> => {
      setIsSigningOut(true);
      try {
        const result = await session.logout(options);
        setObstacle(result.signedOut ? null : { kind: 'unsynchronized' });
      } catch (error) {
        setObstacle({ kind: 'failed', message: describeSignOutFailure(error) });
      }
      setIsSigningOut(false);
    },
    [session],
  );
  return { isSigningOut, obstacle, signOut, stay: () => setObstacle(null) };
}
