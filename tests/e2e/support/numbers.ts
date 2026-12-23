import type { RenderedPage } from './pdf';

/**
 * Digits as on a dot matrix display, five by seven. They were not taken from the outlines that the
 * application draws, so a wrong outline there does not match its digit here.
 */
const DIGITS = [
  ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  ['..#', '.##', '#.#', '..#', '..#', '..#', '..#'],
  ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
  ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
] as const;

/** Whether there is ink at a position. */
type Ink = (x: number, y: number) => boolean;

const ROWS = 21;
const COLUMNS = 33;
/** Samples per cell and direction. */
const SAMPLES = 3;

/** The drawing without the paper around it, as shares of ink in a grid. Its proportions are kept. */
function toGrid(width: number, height: number, isInk: Ink): number[] {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isInk(x, y)) continue;
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  }
  if (right < 0) throw new Error('There is no number here.');
  const cell = (bottom + 1 - top) / ROWS;
  const start = (left + right + 1) / 2 - (COLUMNS / 2) * cell;
  return Array.from({ length: ROWS * COLUMNS }, (_, index) => {
    let ink = 0;
    for (let sample = 0; sample < SAMPLES ** 2; sample += 1) {
      const x = Math.floor(start + ((index % COLUMNS) + ((sample % SAMPLES) + 0.5) / SAMPLES) * cell);
      const y = Math.floor(top + (Math.floor(index / COLUMNS) + (Math.floor(sample / SAMPLES) + 0.5) / SAMPLES) * cell);
      if (x >= left && x <= right && isInk(x, y)) ink += 1;
    }
    return ink / SAMPLES ** 2;
  });
}

function reference(number: number): number[] {
  const digits = [...String(number)].map((digit) => DIGITS[Number(digit)]!);
  const rows = Array.from({ length: 7 }, (_, row) => digits.map((digit) => digit[row]).join('.'));
  return toGrid(rows[0]!.length, rows.length, (x, y) => rows[y]?.[x] === '#');
}

/** From 0 for drawings that share no ink to 1 for equal ones. */
function similarity(one: readonly number[], other: readonly number[]): number {
  const product = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0);
  return product(one, other) / Math.sqrt(product(one, one) * product(other, other));
}

/** Reads the number from 1 to `largest` inside a pin on a rendered page, given in device pixels. */
export function readNumber(page: RenderedPage, center: { x: number; y: number }, radius: number, largest: number): number {
  const size = Math.ceil(radius * 2);
  const found = toGrid(
    size,
    size,
    // Only inside the rim of the pin, which is dark as well.
    (x, y) =>
      Math.hypot(x - radius, y - radius) < radius &&
      Math.max(...page.pixel(center.x - radius + x, center.y - radius + y)) < 110,
  );
  const likeness = Array.from({ length: largest }, (_, index) => similarity(found, reference(index + 1)));
  return likeness.indexOf(Math.max(...likeness)) + 1;
}
