export interface Distribution {
  readonly count: number;
  readonly min: number;
  readonly median: number;
  readonly max: number;
  readonly total: number;
}

export function describe(values: readonly number[]): Distribution {
  const sorted = values.toSorted((a, b) => a - b);
  const [min, max] = [sorted.at(0), sorted.at(-1)];
  const middle = (sorted.length - 1) / 2;
  const [below, above] = [sorted[Math.floor(middle)], sorted[Math.ceil(middle)]];
  if (min === undefined || max === undefined || below === undefined || above === undefined) {
    throw new Error('Nothing was measured.');
  }
  return { count: sorted.length, min, median: (below + above) / 2, max, total: sum(sorted) };
}

export function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
