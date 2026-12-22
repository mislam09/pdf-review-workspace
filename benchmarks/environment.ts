import { arch, cpus, loadavg, release, totalmem, type } from 'node:os';
import { command, dotnetVersion, queryRow } from './installation';

export interface Environment {
  /** Commit the measured code was built from; "+changes" if there were uncommitted ones. */
  readonly commit: string;
  readonly host: string;
  readonly processor: string;
  readonly memoryGiB: number;
  /** Processes competing for the processor when the measurement began, averaged over a minute. */
  readonly loadAverage: number;
  readonly docker: string;
  readonly node: string;
  readonly aspNetCore: string;
  readonly postgresql: string;
}

const toGiB = (bytes: number): number => Math.round((bytes / 1024 ** 3) * 10) / 10;

export async function describeEnvironment(): Promise<Environment> {
  const [commit, changes, docker, aspNetCore, [postgresql]] = await Promise.all([
    command('git', 'rev-parse', '--short=12', 'HEAD'),
    // The results themselves are written by this script and do not change what is measured.
    command('git', 'status', '--porcelain', '--', '.', ':!benchmarks/results.json', ':!docs'),
    command('docker', 'info', '--format', '{{json .}}').then((info) => describeDocker(JSON.parse(info))),
    dotnetVersion(),
    queryRow('SHOW server_version'),
  ]);
  const processors = cpus();
  return {
    commit: changes === '' ? commit : `${commit}+changes`,
    host: `${type()} ${release()} ${arch()}`,
    processor: `${processors[0]?.model ?? 'unknown'}, ${processors.length} cores`,
    memoryGiB: toGiB(totalmem()),
    loadAverage: Math.round((loadavg()[0] ?? 0) * 10) / 10,
    docker,
    node: process.versions.node,
    aspNetCore,
    postgresql: postgresql ?? 'unknown',
  };
}

function describeDocker(info: { ServerVersion: string; NCPU: number; MemTotal: number; OperatingSystem: string }): string {
  return `${info.ServerVersion} on ${info.OperatingSystem}, ${info.NCPU} CPUs, ${toGiB(info.MemTotal)} GiB memory`;
}
