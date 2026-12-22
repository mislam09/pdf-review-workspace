import { useEffect, useState, type ChangeEvent } from 'react';
import { ApiError } from '../api/errors';
import type { AccountDialogMode } from '../app/accountActions';
import { requestMessage } from '../app/requestMessage';
import { useInitialFocus } from '../app/useInitialFocus';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { TextField } from '../ui/Field';
import { Notice } from '../ui/Notice';
import styles from './AccountDialog.module.css';
import type { SessionStore } from './session';

type FieldName = 'username' | 'displayName' | 'password';
type FieldErrors = Readonly<Partial<Record<FieldName, string>>>;

interface AccountDialogProps {
  readonly session: SessionStore;
  readonly initialMode: AccountDialogMode;
  readonly onClose: () => void;
}

export function AccountDialog({ session, initialMode, onClose }: AccountDialogProps) {
  const [mode, setMode] = useState(initialMode);
  // After a session ended, the same person usually signs in again.
  const [values, setValues] = useState({ username: session.state.user?.username ?? '', displayName: '', password: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const fields = useInitialFocus<HTMLDivElement>();
  const isCreating = mode === 'create';

  useEffect(() => {
    fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors, fields]);

  const field = (name: FieldName) => ({
    name,
    value: values[name],
    error: errors[name],
    required: true,
    onChange: (event: ChangeEvent<HTMLInputElement>) => setValues({ ...values, [name]: event.target.value }),
  });

  function switchMode() {
    setMode(isCreating ? 'sign-in' : 'create');
    setErrors({});
    setProblem(null);
  }

  async function submit() {
    const missing = findMissing(values, isCreating);
    setErrors(missing);
    setProblem(null);
    if (Object.keys(missing).length > 0) return;
    setIsSending(true);
    try {
      const { displayName, password } = values;
      // Keyboards that suggest words like to add a space, which no username contains.
      const username = values.username.trim();
      if (isCreating) await session.register({ username, displayName, password });
      else await session.login({ username, password });
      onClose();
    } catch (error) {
      const fieldErrors = readFieldErrors(error);
      setErrors(fieldErrors);
      if (Object.keys(fieldErrors).length === 0) setProblem(requestMessage(error));
      setIsSending(false);
    }
  }

  return (
    <Dialog
      title={isCreating ? 'Create account' : 'Sign in'}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={isSending}
      footer={
        <>
          <Button variant="quiet" className={styles.switch} onClick={switchMode} disabled={isSending}>
            {isCreating ? 'Use an existing account' : 'Create account'}
          </Button>
          <Button type="submit" variant="primary" disabled={isSending}>
            {isCreating ? 'Create account' : 'Sign in'}
          </Button>
        </>
      }
    >
      <p>
        {isCreating
          ? `The account exists only on this server, ${location.host}. There is no way to recover or reset a forgotten password.`
          : `Use your account on this server, ${location.host}. Accounts of other servers do not work here.`}
      </p>
      <div ref={fields} className={styles.fields}>
        <TextField
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          hint={isCreating ? '3 to 32 letters, digits, dots, dashes or underscores. You sign in with it.' : undefined}
          {...field('username')}
        />
        {isCreating && (
          <TextField
            label="Display name"
            autoComplete="name"
            dir="auto"
            hint="Other people see it next to your comments."
            {...field('displayName')}
          />
        )}
        <TextField
          label="Password"
          type="password"
          autoComplete={isCreating ? 'new-password' : 'current-password'}
          hint={isCreating ? 'At least 10 characters. Keep it in a safe place.' : undefined}
          {...field('password')}
        />
      </div>
      {problem && (
        <Notice tone="error" live>
          {problem}
        </Notice>
      )}
    </Dialog>
  );
}

function findMissing(values: Readonly<Record<FieldName, string>>, isCreating: boolean): FieldErrors {
  return {
    ...(values.username.trim() === '' && { username: 'Enter your username.' }),
    ...(isCreating && values.displayName.trim() === '' && { displayName: 'Enter the name that others should see.' }),
    ...(values.password === '' && { password: 'Enter your password.' }),
  };
}

/** Problems the server found, next to the fields they belong to. */
function readFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiError)) return {};
  if (error.is(409, 'username_taken')) return { username: 'This username is taken. Choose another one.' };
  const { username, displayName, password } = error.errors;
  return {
    ...(username && { username: username.join(' ') }),
    ...(displayName && { displayName: displayName.join(' ') }),
    ...(password && { password: password.join(' ') }),
  };
}
