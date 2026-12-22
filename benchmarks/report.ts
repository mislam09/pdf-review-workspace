import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BenchmarkResult, DocumentResult } from './benchmark';
import { repositoryRoot } from './installation';
import type { Distribution } from './statistics';
import { PULL_SIZE, WARM_UP_REPETITIONS } from './timing';
import { BATCH_SIZE, totalBytes, type EditTraffic, type EntityCounts } from './traffic';
import { REVIEW_MIX, type EditKind } from './workload';

const RESULTS_FILE = join(repositoryRoot, 'benchmarks/results.json');
const DOCUMENT_FILE = join(repositoryRoot, 'docs/benchmark.md');
const START = '<!-- results: written by npm run benchmark, do not edit -->';
const END = '<!-- end of results -->';

/** The author sends the data once and the other person fetches it once. */
const TRANSFERS_PER_EDIT = 2;

/** Writes the raw numbers, and the readable version into the page that explains the method. */
export async function writeReport(result: BenchmarkResult): Promise<void> {
  const page = await readFile(DOCUMENT_FILE, 'utf8');
  const [before, rest] = split(page, START);
  const [, after] = split(rest, END);
  await writeFile(RESULTS_FILE, `${JSON.stringify(result, roundNumbers, 2)}\n`);
  await writeFile(DOCUMENT_FILE, `${before}${START}\n\n${renderResults(result)}\n\n${END}${after}`);
}

/** Times come with a dozen decimals that mean nothing. */
function roundNumbers(_key: string, value: unknown): unknown {
  return typeof value === 'number' ? Number(value.toFixed(3)) : value;
}

function split(text: string, separator: string): [string, string] {
  const index = text.indexOf(separator);
  if (index < 0) throw new Error(`docs/benchmark.md does not contain the line "${separator}".`);
  return [text.slice(0, index), text.slice(index + separator.length)];
}

function renderResults(result: BenchmarkResult): string {
  const { documents } = result;
  return [
    `Measured on ${result.measuredAt.slice(0, 10)} with \`${result.command}\`, seed ${result.seed}, commit \`${result.environment.commit}\`.`,
    '### Documents',
    renderDocuments(documents),
    '### Edits sent one at a time',
    renderEditSizes(documents),
    renderSingleTotals(documents),
    `### ${BATCH_SIZE} edits sent together`,
    renderBatchTotals(documents),
    '### Times',
    renderTimes(result),
    '### Checks in the same run',
    renderChecks(result),
    '### Environment',
    renderEnvironment(result),
  ].join('\n\n');
}

function renderDocuments(documents: readonly DocumentResult[]): string {
  return table(
    ['Document', 'PDF', 'Pages', 'At the start', `After ${editCount(documents)} single edits`, `After ${BATCH_SIZE} more in a batch`],
    documents.map(({ name, pdfBytes, pageCount, single, batch }) => [
      name,
      megabytes(pdfBytes),
      String(pageCount),
      entities(single.before),
      entities(single.after),
      entities(batch.after),
    ]),
  );
}

function renderEditSizes(documents: readonly DocumentResult[]): string {
  const rows = documents.map(({ name, single: { operations, fullState, fullStateGzip } }) => [
    name,
    range(operations.request),
    range(operations.response),
    range(operations.ownChanges),
    range(operations.readerChanges),
    range(fullState),
    range(fullStateGzip),
  ]);
  const mix = documents.map(({ name, single }) => {
    const kinds = Object.keys(REVIEW_MIX) as EditKind[];
    return `${name.toLowerCase()} ${kinds.map((kind) => `${single.edits[kind] ?? 0} ${kind}`).join(', ')}`;
  });
  return [
    'Size of the JSON bodies per edit in kB, median (smallest to largest):',
    table(
      ['Document', 'Operation sent', 'Outcome received', 'Own change fetched', 'Change fetched by the other person', 'All marks and replies', 'The same, gzip'],
      rows,
    ),
    `Kinds of edits: ${mix.join('; ')}.`,
  ].join('\n\n');
}

function renderSingleTotals(documents: readonly DocumentResult[]): string {
  return [
    `Total for ${editCount(documents)} edits that one other person receives, and in brackets how it compares with the operations:`,
    table(
      ['Document', 'Operations', 'Full state per edit', 'Full state per edit, gzip', 'Whole PDF per edit (manual baseline)'],
      documents.map(({ name, pdfBytes, single }) => [
        name,
        ...compare(single),
        megabytes(pdfBytes * single.fullState.count * TRANSFERS_PER_EDIT),
      ]),
    ),
    `The same with HTTP headers. Here a request and its answer have ${headerRange(documents)} of them, and an edit takes three requests with the operations and two with the full state:`,
    table(
      ['Document', 'Operations', 'Full state per edit', 'Full state per edit, gzip'],
      documents.map(({ name, single }) => [name, ...compare(single, { withHeaders: true })]),
    ),
  ].join('\n\n');
}

function headerRange(documents: readonly DocumentResult[]): string {
  const headers = documents.map(({ single }) => single.operations.headers);
  const [smallest, largest] = [Math.min(...headers.map(({ min }) => min)), Math.max(...headers.map(({ max }) => max))];
  return `${(smallest / 1000).toFixed(1)} to ${kilobytes(largest)}`;
}

function renderBatchTotals(documents: readonly DocumentResult[]): string {
  return [
    `Total when the ${BATCH_SIZE} edits go out in one request. The full state then has to be sent only once:`,
    table(
      ['Document', 'Operations', 'Full state once', 'Full state once, gzip', 'Whole PDF once (manual baseline)'],
      documents.map(({ name, pdfBytes, batch }) => [name, ...compare(batch), megabytes(pdfBytes * TRANSFERS_PER_EDIT)]),
    ),
  ].join('\n\n');
}

/** Bytes of the operations, of the full state, and of the compressed full state. */
function compare({ operations, fullState, fullStateGzip }: EditTraffic, { withHeaders = false } = {}): string[] {
  const { headers } = operations;
  const headersPerRequest = withHeaders ? headers.total / headers.count : 0;
  const reference = totalBytes(operations) + headersPerRequest * headers.count;
  const alternatives = [fullState, fullStateGzip].map(({ total, count }) => {
    const bytes = (total + headersPerRequest * count) * TRANSFERS_PER_EDIT;
    return `${kilobytes(bytes)} (${ratio(bytes / reference)})`;
  });
  return [kilobytes(reference), ...alternatives];
}

function editCount(documents: readonly DocumentResult[]): number {
  return documents[0]?.single.fullState.count ?? 0;
}

function renderTimes({ batchTiming, pullTiming }: BenchmarkResult): string {
  const { before, after, applyMs, requestBytes } = batchTiming;
  return [
    `Medium document, ${applyMs.count} repetitions each after ${WARM_UP_REPETITIONS} that are not counted, from sending the request to the last byte of the answer. The batches made the document grow from ${entities(before)} to ${entities(after)}.`,
    table(
      ['Request', 'JSON body', 'Median', 'Range'],
      [
        [`Apply ${BATCH_SIZE} operations`, `${kilobytes(requestBytes.median)} sent`, ...times(applyMs)],
        [`Fetch ${PULL_SIZE} changes`, `${kilobytes(pullTiming.changesBytes)} received`, ...times(pullTiming.changesMs)],
        ['Fetch the complete state', `${kilobytes(pullTiming.snapshotBytes)} received`, ...times(pullTiming.snapshotMs)],
      ],
    ),
    `The answer to a fetch that finds nothing new has ${pullTiming.emptyBytes} bytes.`,
  ].join('\n\n');
}

function renderChecks({ convergence, duplicates }: BenchmarkResult): string {
  return [
    `- Convergence: two people made ${convergence.edits} edits in a document with few marks, at the same time and over a connection that lost requests (${convergence.lostRequests}) and answers (${convergence.lostResponses}). Afterwards both devices and the server held the same ${convergence.marks} marks and ${convergence.replies} replies. ${convergence.refusedEdits} edits conflicted with somebody else's, or built on one that did, and were kept on the device for a decision.`,
    `- One effect per operation: PostgreSQL held exactly one change, one receipt and one sequence number for each of the ${convergence.acceptedOperations} accepted operations.`,
    `- Repeated delivery: the same batch of ${duplicates.operations} operations was sent ${duplicates.deliveries} times, three of them at once. It was applied once, and every answer named the same outcomes. A known operation ID with other content was refused.`,
  ].join('\n');
}

function renderEnvironment({ environment }: BenchmarkResult): string {
  return [
    `- Computer: ${environment.processor}, ${environment.memoryGiB} GiB memory, ${environment.host}, load average ${environment.loadAverage} at the start`,
    `- Docker ${environment.docker}`,
    `- ASP.NET Core ${environment.aspNetCore}, PostgreSQL ${environment.postgresql}, client modules in Node.js ${environment.node}`,
  ].join('\n');
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

function kilobytes(bytes: number): string {
  return `${oneDecimal(bytes / 1000)} kB`;
}

function megabytes(bytes: number): string {
  return `${oneDecimal(bytes / 1_000_000)} MB`;
}

function oneDecimal(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function entities({ marks, replies }: EntityCounts): string {
  return `${marks} marks, ${replies} replies`;
}

function range({ median, min, max }: Distribution): string {
  const [middle, smallest, largest] = [median, min, max].map((bytes) => (bytes / 1000).toFixed(1));
  return `${middle} (${smallest} to ${largest})`;
}

function ratio(factor: number): string {
  return `${factor.toFixed(factor < 10 ? 1 : 0)}×`;
}

function times({ median, min, max }: Distribution): [string, string] {
  return [`${median.toFixed(1)} ms`, `${min.toFixed(1)} to ${max.toFixed(1)} ms`];
}
