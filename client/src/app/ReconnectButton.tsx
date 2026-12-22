import { Button } from '../ui/Button';
import { useServices } from './services';

/** Asks the server again now, instead of waiting for the next attempt the application makes by itself. */
export function ReconnectButton() {
  const { online } = useServices();
  if (!online) return null;
  return (
    <Button onClick={() => void online.retryNow().catch((error: unknown) => console.error('Trying again failed', error))}>
      Try again
    </Button>
  );
}
