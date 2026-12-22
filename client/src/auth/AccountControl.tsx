import { ChevronDown, LogIn, LogOut } from 'lucide-react';
import { useAccountActions } from '../app/accountActions';
import { useSession } from '../app/hooks';
import { Button } from '../ui/Button';
import { Menu, type MenuItem } from '../ui/Menu';
import styles from './AccountControl.module.css';

/** "Sign in", or the name of the account in use with its menu. */
export function AccountControl() {
  const session = useSession();
  const actions = useAccountActions();
  if (!session || !actions) return null;
  const { user, status } = session;
  if (!user) return <Button onClick={() => actions.signIn()}>Sign in</Button>;

  const signOut: MenuItem = {
    id: 'sign-out',
    label: 'Sign out',
    description: 'Removes shared documents from this device',
    icon: LogOut,
    disabled: actions.isSigningOut,
    onSelect: actions.signOut,
  };
  const signIn: MenuItem = {
    id: 'sign-in',
    label: 'Sign in again',
    description: 'Your session has ended',
    icon: LogIn,
    onSelect: () => actions.signIn(),
  };
  return (
    <Menu
      items={status === 'expired' ? [signIn, signOut] : [signOut]}
      trigger={(props) => (
        <Button variant="quiet" className={styles.account} title={`Signed in as ${user.username}`} {...props}>
          <span className={styles.name} dir="auto">
            {user.displayName}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </Button>
      )}
    />
  );
}
