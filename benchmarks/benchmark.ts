import { createHash } from 'node:crypto';
import { checkConvergence, checkDuplicates, type ConvergenceResult, type DuplicateResult } from './checks';
import { describeEnvironment, type Environment } from './environment';
import { buildImage, ORIGIN, remove, start } from './installation';
import { Participant } from './participant';
import { seededRandom, type Random } from './random';
import { writeReport } from './report';
import { createSamplePdf } from './samplePdf';
import { measureBatches, measurePulls, type BatchTiming, type PullTiming } from './timing';
import { measureBatch, measureEdits, type EditTraffic } from './traffic';
import { CONTESTED_MIX, REVIEW_MIX, Workload } from './workload';

const SEED = 20260101;
const EDITS_PER_DOCUMENT = 100;
const TIMING_REPETITIONS = 20;

interface DocumentPlan {
  readonly name: string;
  readonly pageCount: number;
  readonly targetBytes: number;
  readonly existingMarks: number;
}

const DOCUMENTS = {
  small: { name: 'Small', pageCount: 12, targetBytes: 300_000, existingMarks: 100 },
  medium: { name: 'Medium', pageCount: 60, targetBytes: 3_000_000, existingMarks: 300 },
  large: { name: 'Large', pageCount: 200, targetBytes: 15_000_000, existingMarks: 600 },
} satisfies Record<string, DocumentPlan>;

/** For the check with two people who keep getting in each other's way. */
const CONTESTED: DocumentPlan = { name: 'Contested', pageCount: 5, targetBytes: 100_000, existingMarks: 15 };

export interface DocumentResult {
  readonly name: string;
  readonly pageCount: number;
  readonly pdfBytes: number;
  /** Edits sent one at a time. */
  readonly single: EditTraffic;
  /** As many edits again, sent together. */
  readonly batch: EditTraffic;
}

export interface BenchmarkResult {
  readonly measuredAt: string;
  readonly command: string;
  readonly seed: number;
  readonly environment: Environment;
  readonly documents: readonly DocumentResult[];
  readonly batchTiming: BatchTiming;
  readonly pullTiming: PullTiming;
  readonly convergence: ConvergenceResult;
  readonly duplicates: DuplicateResult;
}

export async function runBenchmark(): Promise<void> {
  report('Building the application image');
  await buildImage();
  try {
    await Promise.race([measureAndReport(), interruption()]);
  } finally {
    report('Removing the containers, volumes and image');
    await remove();
  }
}

/** Turns Ctrl+C or a closed terminal into an error, so that everything is still removed. */
function interruption(): Promise<never> {
  return new Promise((_, reject) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.once(signal, () => reject(new Error(`Stopped by ${signal}.`)));
    }
  });
}

async function measureAndReport(): Promise<void> {
  report('Starting the server with an empty database');
  await start();
  await writeReport(await measure());
  report('Wrote benchmarks/results.json and the results section of docs/benchmark.md');
}

async function measure(): Promise<BenchmarkResult> {
  const environment = await describeEnvironment();
  const random = seededRandom(SEED);
  const workload = new Workload(random, REVIEW_MIX);
  const people = [
    await Participant.register(ORIGIN, 'alex', 'Alex'),
    await Participant.register(ORIGIN, 'sam', 'Sam'),
  ] as const;
  try {
    const documents: DocumentResult[] = [];
    let mediumId = '';
    for (const plan of Object.values(DOCUMENTS)) {
      report(`${plan.name} document: ${plan.existingMarks} marks, then edits one by one and in a batch`);
      const { id, pdfBytes } = await shareDocument(people, plan, workload, random);
      const single = await measureEdits(people, id, workload, EDITS_PER_DOCUMENT);
      const batch = await measureBatch(people, id, workload);
      documents.push({ name: plan.name, pageCount: plan.pageCount, pdfBytes, single, batch });
      if (plan === DOCUMENTS.medium) mediumId = id;
    }

    report(`Medium document: timing batches and pulls, ${TIMING_REPETITIONS} times each`);
    const batchTiming = await measureBatches(people, mediumId, workload, TIMING_REPETITIONS);
    const pullTiming = await measurePulls(people[1], mediumId, TIMING_REPETITIONS);

    report('Checking convergence and repeated deliveries');
    const { id: contestedId } = await shareDocument(people, CONTESTED, workload, random);
    const convergence = await checkConvergence(people, contestedId, new Workload(random, CONTESTED_MIX), random);
    const duplicates = await checkDuplicates(people[0], contestedId, workload);
    return {
      measuredAt: new Date().toISOString(),
      command: 'npm run benchmark',
      seed: SEED,
      environment,
      documents,
      batchTiming,
      pullTiming,
      convergence,
      duplicates,
    };
  } finally {
    await Promise.all(people.map((person) => person.close()));
  }
}

/** The first person publishes a document and invites the second. Both add the marks it starts with. */
async function shareDocument(
  people: readonly [Participant, Participant],
  plan: DocumentPlan,
  workload: Workload,
  random: Random,
): Promise<{ id: string; pdfBytes: number }> {
  const [owner, reviewer] = people;
  const pdf = await createSamplePdf({ ...plan, random });
  const { id } = await owner.api.createDocument({
    publishKey: owner.store.environment.newId(),
    title: plan.name,
    originalName: `${plan.name}.pdf`,
    sha256: createHash('sha256').update(pdf).digest('hex'),
    file: new Blob([pdf], { type: 'application/pdf' }),
  });
  await owner.api.completePublish(id);
  const { token } = await owner.api.createInvitation(id, 'reviewer');
  await reviewer.api.acceptInvitation(token);
  for (const person of people) await person.open(id);

  for (let mark = 0; mark < plan.existingMarks; mark += 1) {
    const person = mark % 3 === 2 ? reviewer : owner;
    const markId = await person.commands.createMark(id, workload.newMark(plan.pageCount));
    // Discussions make up a good part of a real review.
    if (random() < 0.4) await workload.reply(person, id, markId);
  }
  // Each has to see what the other added.
  for (const person of [...people, owner]) await person.synchronize(id);
  return { id, pdfBytes: pdf.byteLength };
}

function report(message: string): void {
  process.stdout.write(`${message}\n`);
}
