import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifestJson from '../../../tests/fixtures/manifest.json';
import { sha256Hex } from '../../src/storage/hash';

/** One piece of text the fixture generator drew, in PDF user space. */
export interface KnownText {
  readonly text: string;
  /** Start of the baseline. */
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** Counter-clockwise rotation of the text inside the page's own coordinate system. */
  readonly rotate: number;
  readonly width: number;
}

export interface KnownPage {
  readonly rotate: number;
  readonly mediaBox: readonly [number, number, number, number];
  readonly cropBox: readonly [number, number, number, number];
  readonly items: readonly KnownText[];
}

export interface KnownFixture {
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly pageCount?: number;
  readonly pages?: readonly KnownPage[];
}

export const manifest = manifestJson as unknown as Record<string, KnownFixture>;

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(import.meta.dirname, '../../../tests/fixtures/pdf', name)));
}

export function knownPages(name: string): readonly KnownPage[] {
  const pages = manifest[name]?.pages;
  if (!pages) throw new Error(`No page data for ${name} in the fixture manifest`);
  return pages;
}

/**
 * Displayed position of a user-space point in pixels at `zoom`, from the page's top-left
 * corner. Worked out by hand for each rotation, independently of the code under test.
 */
export function displayedAt(
  { rotate, cropBox: [x0, y0, x1, y1] }: KnownPage,
  [x, y]: readonly [number, number],
  zoom: number,
): { x: number; y: number } {
  const byRotation: Record<number, readonly [number, number]> = {
    0: [x - x0, y1 - y],
    90: [y - y0, x - x0],
    180: [x1 - x, y - y0],
    270: [y1 - y, x1 - x],
  };
  const position = byRotation[rotate];
  if (!position) throw new Error(`Unexpected page rotation ${rotate}`);
  return { x: position[0] * zoom, y: position[1] * zoom };
}

/** The checksum that the application stores for these bytes. */
export const sha256 = (bytes: Uint8Array): Promise<string> => sha256Hex(new Uint8Array(bytes));
