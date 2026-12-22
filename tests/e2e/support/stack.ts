import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { APP_PORT, APP_URL, repositoryRoot } from './environment';

const run = promisify(execFile);
/** Another name lets a second checkout run the tests at the same time, together with E2E_APP_PORT. */
const PROJECT = process.env.E2E_PROJECT ?? 'pdf-review-workspace-e2e';

/** Runs Docker Compose against the test project only: the shipped compose.yaml plus test overrides. */
async function compose(...args: string[]): Promise<string> {
  const { stdout } = await run(
    'docker',
    [
      'compose',
      '--project-name', PROJECT,
      '--file', join(repositoryRoot, 'compose.yaml'),
      '--file', join(repositoryRoot, 'tests/e2e/compose.e2e.yaml'),
      ...args,
    ],
    { cwd: repositoryRoot, env: { ...process.env, APP_PORT: String(APP_PORT), E2E_IMAGE: `pdf-review-workspace:${PROJECT}` }, maxBuffer: 32 * 1024 * 1024 },
  );
  return stdout;
}

export async function startStack(): Promise<void> {
  if (process.env.E2E_SKIP_BUILD !== '1') await compose('build');
  await compose('up', '--detach', '--wait', '--wait-timeout', '180');
}

/** Removes the containers and volumes of the test project. */
export async function removeStack(): Promise<void> {
  await compose('down', '--volumes', '--remove-orphans');
}

export async function stopApp(): Promise<void> {
  await compose('stop', 'app');
}

export async function startApp(): Promise<void> {
  await compose('up', '--detach', '--no-deps', '--wait', '--wait-timeout', '120', 'app');
}

export async function restartApp(): Promise<void> {
  await stopApp();
  await startApp();
}

/** Runs one SQL statement and returns its rows as arrays of text. */
export async function sql(statement: string): Promise<string[][]> {
  const output = await compose(
    'exec', '--no-TTY', 'db',
    'psql', '--username', 'pdf_review', '--dbname', 'pdf_review',
    '--no-align', '--tuples-only', '--field-separator', '\u001f', '--set', 'ON_ERROR_STOP=1', '--command', statement,
  );
  return output.split('\n').filter(Boolean).map((line) => line.split('\u001f'));
}

/** SHA-256 of a stored original, computed inside the container from the bytes on its volume. */
export async function storedFileHash(documentId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(documentId)) throw new Error('Expected a document ID.');
  const output = await compose(
    'exec', '--no-TTY', 'app',
    'sh', '-c', `sha256sum /data/documents/${documentId}.pdf 2>/dev/null || true`,
  );
  return output.trim().split(/\s+/)[0] || null;
}

export async function appLogs(): Promise<string> {
  return compose('logs', '--no-color', 'app');
}

export async function appIsHealthy(): Promise<boolean> {
  try {
    return (await fetch(new URL('health/ready', APP_URL))).ok;
  } catch {
    return false;
  }
}
