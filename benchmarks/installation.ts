import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));

const PROJECT = 'pdf-review-workspace-benchmark';
const IMAGE = 'pdf-review-workspace:benchmark';
const PORT = process.env.BENCHMARK_PORT ?? '8292';

export const ORIGIN = `http://localhost:${PORT}`;

export async function command(program: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(program, args, {
    cwd: repositoryRoot,
    env: { ...process.env, APP_PORT: PORT },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

/** Compose for the benchmark's own project: the shipped setup plus its overrides. */
function compose(...args: string[]): Promise<string> {
  const files = ['compose.yaml', 'benchmarks/compose.benchmark.yaml'].flatMap((file) => ['--file', join(repositoryRoot, file)]);
  return command('docker', 'compose', '--project-name', PROJECT, ...files, ...args);
}

export async function buildImage(): Promise<void> {
  await compose('build', 'app');
}

/** Starts the server with an empty database. */
export async function start(): Promise<void> {
  // An interrupted run can have left data behind.
  await compose('down', '--volumes', '--remove-orphans');
  await compose('up', '--detach', '--wait', '--wait-timeout', '180');
}

/** Removes the containers, volumes and image of the benchmark. */
export async function remove(): Promise<void> {
  await compose('down', '--volumes', '--remove-orphans');
  await command('docker', 'image', 'rm', IMAGE);
}

/** Runs one SQL statement and returns the columns of its only row. */
export async function queryRow(statement: string): Promise<string[]> {
  const output = await compose(
    'exec', '--no-TTY', 'db',
    'psql', '--username', 'pdf_review', '--dbname', 'pdf_review',
    '--no-align', '--tuples-only', '--set', 'ON_ERROR_STOP=1', '--command', statement,
  );
  return output.split('|');
}

export async function dotnetVersion(): Promise<string> {
  const runtimes = await compose('exec', '--no-TTY', 'app', 'dotnet', '--list-runtimes');
  return /Microsoft\.AspNetCore\.App (\S+)/.exec(runtimes)?.[1] ?? 'unknown';
}
