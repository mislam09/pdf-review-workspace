// Tests backup.sh and restore.sh with a real server and database in a Compose project of its own,
// which is removed at the end. Run with: npm run test:backup
// BACKUP_TEST_KEEP_STACK=1 leaves the containers there, so that their logs can be read.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Browser } from './browser.mjs';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const port = process.env.BACKUP_TEST_PORT ?? '8293';
const origin = `http://localhost:${port}`;
const environment = {
  ...process.env,
  COMPOSE_PROJECT_NAME: 'pdf-review-workspace-backup-test',
  COMPOSE_FILE: 'compose.yaml:scripts/tests/compose.test.yaml',
  APP_PORT: port,
};
const password = randomUUID();
const alex = new Browser(origin);
let directory;
/** A backup of the data that `before` creates. */
let archive;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'backup test '));
  await compose('down', '--volumes');
  await compose('up', '--detach', '--build', '--wait');
  await alex.post('/api/auth/register', { username: 'alex', displayName: 'Alex', password });
  const document = await alex.share('Quickstart', await readFile(join(repository, 'client/public/quickstart.pdf')));
  await alex.post(`/api/documents/${document.id}/operations`, { operations: [newNote('Проверить "this" 🙂')] });
  archive = await backUp();
});

after(async () => {
  if (process.env.BACKUP_TEST_KEEP_STACK !== '1') {
    await compose('down', '--volumes');
    await run('docker', ['image', 'rm', 'pdf-review-workspace:backup-test']);
  }
  await rm(directory, { recursive: true });
});

test('a backup is private and shows no secrets', async () => {
  const databasePassword = await compose('exec', '--no-TTY', 'db', 'cat', '/run/secrets/app/db-password');
  const { output } = await script('backup.sh', [directory]);
  assert.ok(databasePassword.length > 20 && !output.includes(databasePassword));
  assert.equal((await stat(archive)).mode & 0o777, 0o600);
  assert.ok(await isAppRunning());
});

for (const step of ['Stopping the web server', 'Copying the database', 'Copying uploaded PDFs']) {
  test(`the server runs again after Ctrl+C, pressed twice, at "${step}"`, async () => {
    const files = await readdir(directory);
    const { code, output } = await script('backup.sh', [directory], { interruptAt: [step, 'Starting the web server again'] });
    assert.equal(code, 130, output);
    assert.match(output, /no archive was written/);
    assert.ok(await isAppRunning());
    await requireNoLeftovers();
    assert.deepEqual(await readdir(directory), files);
  });
}

test('a server that was stopped before the backup stays stopped', async () => {
  await compose('stop', 'app');
  await backUp();
  assert.equal(await isAppRunning(), false);
  await startApp();
});

test('a backup fails when the server is started while the data is copied', async () => {
  // The lock makes pg_dump wait, so that there is time to start the server.
  const lock = compose('exec', '--no-TTY', 'db', 'psql', '--username', 'pdf_review', '--command',
    "BEGIN; LOCK TABLE users IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(60)").catch(() => 'released');
  await until("SELECT count(*) = 1 FROM pg_locks WHERE mode = 'AccessExclusiveLock' AND granted AND relation = 'users'::regclass");
  const backup = script('backup.sh', [directory]);
  await until("SELECT count(*) = 1 FROM pg_stat_activity WHERE application_name = 'pg_dump' AND wait_event_type = 'Lock'");
  await startApp();
  await sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE wait_event = 'PgSleep'");
  assert.equal(await lock, 'released');
  const { code, output } = await backup;
  assert.equal(code, 1, output);
  assert.match(output, /was started while the data was being copied/);
});

test('an archive that is damaged, incomplete or from a newer version changes nothing', async () => {
  const bytes = await readFile(archive);
  const damaged = Buffer.from(bytes);
  damaged[Math.floor(bytes.length / 2)] ^= 1;
  const unusable = {
    damaged,
    incomplete: bytes.subarray(0, bytes.length / 2),
    'not an archive': Buffer.from('%PDF-1.7'),
    newer: await readFile(await makeNewerArchive()),
  };
  const state = await readState(alex);
  for (const [name, content] of Object.entries(unusable)) {
    const file = join(directory, `${name}.tar`);
    await writeFile(file, content);
    const { code, output } = await script('restore.sh', ['--replace', file]);
    assert.equal(code, 1, `${name}: ${output}`);
    assert.match(output, /^Error: /m);
    await rm(file);
  }
  assert.deepEqual(await readState(alex), state);
});

test('existing data is replaced only when that is asked for', async () => {
  const state = await readState(alex);
  await alex.share('Added after the backup', await readFile(join(repository, 'tests/fixtures/pdf/rotated-cropped.pdf')));
  const changed = await readState(alex);

  const refused = await script('restore.sh', [archive]);
  assert.equal(refused.code, 1, refused.output);
  assert.match(refused.output, /Nothing was changed/);
  assert.deepEqual(await readState(alex), changed);

  for (const step of ['Stopping the web server', 'Loading the backup']) {
    const interrupted = await script('restore.sh', ['--replace', archive], { interruptAt: [step] });
    assert.equal(interrupted.code, 130, interrupted.output);
    assert.deepEqual(await readState(alex), changed);
    await requireNoLeftovers();
  }

  // From here on the old data may be gone, so the server has to wait for the second attempt.
  const halfway = await script('restore.sh', ['--replace', archive], { interruptAt: ['Replacing the data'] });
  assert.match(halfway.output, /stays off/);
  assert.equal(await isAppRunning(), false);

  const replaced = await script('restore.sh', ['--replace', archive]);
  assert.equal(replaced.code, 0, replaced.output);
  assert.deepEqual(await readState(alex), state);
  await requireNoLeftovers();
});

test('a new installation takes over accounts, sessions, documents and marks', async () => {
  const state = await readState(alex);
  await compose('down', '--volumes');
  const { code, output } = await script('restore.sh', [archive]);
  assert.equal(code, 0, output);
  assert.deepEqual(await readState(alex), state);

  const elsewhere = new Browser(origin);
  await elsewhere.post('/api/auth/login', { username: 'alex', password });
  assert.deepEqual(await readState(elsewhere), state);
});

/** Everything the server stores for a person, without the numbers that restoring moves forward on purpose. */
async function readState(browser) {
  const { documents } = await browser.get('/api/documents');
  return Promise.all(documents.map(async ({ latestSequence: _, ...document }) => {
    const { annotations, replies } = await browser.get(`/api/documents/${document.id}/snapshot`);
    const file = await browser.getBytes(`/api/documents/${document.id}/file`);
    assert.equal(createHash('sha256').update(file).digest('hex'), document.sha256);
    const content = ({ revision: _, ...entry }) => entry;
    return { document, annotations: annotations.map(content), replies: replies.map(content) };
  }));
}

function newNote(body) {
  const payload = { kind: 'note', geometry: { point: [100, 200] }, pageIndex: 0, color: 'yellow', body, quote: null };
  return { opId: randomUUID(), entityId: randomUUID(), expectedRevision: 0, type: 'annotation.create', payload };
}

async function backUp() {
  const { code, output } = await script('backup.sh', [directory]);
  assert.equal(code, 0, output);
  return /^Saved .* in (.*)$/m.exec(output)[1];
}

/** The same backup, but as if the database had a migration that this version does not know. */
async function makeNewerArchive() {
  const content = await mkdtemp(join(directory, 'newer '));
  await run('tar', ['-C', content, '-xf', archive]);
  const manifest = await readFile(join(content, 'manifest.txt'), 'utf8');
  await writeFile(join(content, 'manifest.txt'), manifest.replace(/^schema=.*$/m, 'schema=99991231235959_Later'));
  const files = ['manifest.txt', 'database.dump', 'files.tar'];
  const checksums = await Promise.all(files.map(async (name) =>
    `${createHash('sha256').update(await readFile(join(content, name))).digest('hex')}  ${name}\n`));
  await writeFile(join(content, 'SHA256SUMS'), checksums.join(''));
  await run('tar', ['-C', content, '-cf', join(content, 'newer.tar'), ...files, 'SHA256SUMS']);
  return join(content, 'newer.tar');
}

/** Runs one of the scripts, and presses Ctrl+C each time the next of the given texts appears. */
async function script(name, args, { interruptAt = [] } = {}) {
  // Like in a terminal, the script and the commands it starts form a group that gets the signal together.
  const child = spawn(join(repository, 'scripts', name), args, { env: environment, detached: true });
  const pending = [...interruptAt];
  let output = '';
  const read = (part) => {
    output += part;
    if (pending.length > 0 && output.includes(pending[0])) {
      pending.shift();
      process.kill(-child.pid, 'SIGINT');
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const code = await new Promise((resolve, reject) => child.on('error', reject).on('close', resolve));
  assert.deepEqual(pending, [], `The script did not get that far: ${output}`);
  return { code, output };
}

async function run(program, args) {
  const { stdout } = await promisify(execFile)(program, args, { cwd: repository, env: environment });
  return stdout.trim();
}

function compose(...args) {
  return run('docker', ['compose', '--progress', 'quiet', ...args]);
}

function startApp() {
  return compose('up', '--detach', '--no-deps', '--wait', 'app');
}

async function isAppRunning() {
  return (await compose('ps', '--status', 'running', '--services')).split('\n').includes('app');
}

function sql(statement) {
  return compose('exec', '--no-TTY', 'db', 'psql', '--username', 'pdf_review', '--no-align', '--tuples-only', '--command', statement);
}

async function until(condition) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await sql(condition)) === 't') return;
    await wait(100);
  }
  throw new Error(`Still not true: ${condition}`);
}

/** An interruption may leave neither a helper container nor a half loaded backup behind. */
async function requireNoLeftovers() {
  assert.equal(await run('docker', ['ps', '--all', '--quiet', '--filter', 'name=pdf-review-workspace-data-']), '');
  assert.equal(await sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'pdf_review_%'"), '0');
  assert.equal(await compose('exec', '--no-TTY', 'app', 'ls', '/data'), 'documents\nkeys\nuploads');
}
