import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifestJson from '../../../tests/fixtures/manifest.json';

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
