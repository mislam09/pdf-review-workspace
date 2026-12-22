import type { AnnotationColor, AnnotationShape, PdfPoint } from '../domain/model';
import { quadCorners, readerAxes, type PageBox } from './geometry';

/**
 * How marks look, shared by the on-screen overlay and the exported PDF so that a reviewer
 * sees the same thing in both. Sizes are in PDF points.
 */

export interface MarkColor {
  /** Name shown in the interface and in the comments report. */
  readonly label: string;
  readonly fill: string;
  /** Darker shade for outlines: the fills are too light to stand out as a thin line on white. */
  readonly edge: string;
}

export const MARK_COLORS: Record<AnnotationColor, MarkColor> = {
  yellow: { label: 'Yellow', fill: '#f5d547', edge: '#8a6d00' },
  green: { label: 'Green', fill: '#7fcf8a', edge: '#2f7d3b' },
  blue: { label: 'Blue', fill: '#7bb3f0', edge: '#2b67ab' },
  pink: { label: 'Pink', fill: '#f29ac0', edge: '#b03a71' },
  orange: { label: 'Orange', fill: '#f3a65a', edge: '#a3560a' },
};

export const MARK_INK = '#1b2126';

export const HIGHLIGHT_OPACITY = 0.35;
export const AREA_FILL_OPACITY = 0.12;
export const AREA_OUTLINE_WIDTH = 1.5;
export const NOTE_RADIUS = 9;
export const NOTE_OUTLINE_WIDTH = 1;
export const TAG_HEIGHT = 9;

/** Width of a digit and of the space between two digits, relative to the digits' height. */
export const DIGIT_WIDTH = 0.6;
export const DIGIT_SPACING = 0.16;

const TAG_DIGIT_HEIGHT = 0.6;
const TAG_PADDING = 0.25;
const NOTE_DIGIT_HEIGHT = 1;
/** Widest number that still fits inside the pin's circle, relative to its radius. */
const NOTE_NUMBER_WIDTH = 1.55;

/** Width of a number whose digits are one unit high. */
export function numberWidth(number: number): number {
  const digits = String(number).length;
  return digits * DIGIT_WIDTH + (digits - 1) * DIGIT_SPACING;
}

const clampCenter = (value: number, low: number, high: number, half: number) =>
  Math.min(Math.max(value, low + half), Math.max(high - half, low + half));

export interface NotePin {
  readonly center: PdfPoint;
  readonly radius: number;
  readonly digitHeight: number;
}

/**
 * Places the pin of a note: centered on its anchor or, near the edge of the page, as close to
 * it as the whole pin fits. An exported page ends at its edge and would cut off the number.
 */
export function placePin([x, y]: PdfPoint, number: number, page: PageBox, radius: number = NOTE_RADIUS): NotePin {
  const reach = radius + NOTE_OUTLINE_WIDTH / 2;
  return {
    center: [clampCenter(x, page[0], page[2], reach), clampCenter(y, page[1], page[3], reach)],
    radius,
    // Long numbers get smaller digits so that they fit.
    digitHeight: radius * Math.min(NOTE_DIGIT_HEIGHT, NOTE_NUMBER_WIDTH / numberWidth(number)),
  };
}

export interface NumberTag {
  readonly center: PdfPoint;
  /** Measured along the reader's horizontal, not along the page's x axis. */
  readonly width: number;
  readonly height: number;
  readonly digitHeight: number;
}

/**
 * Places the number tag of a highlight or area: standing on the first corner the reader
 * sees, just outside the mark so that it covers none of it, and moved inwards at the edge
 * of the page.
 */
export function placeNumberTag(
  shape: Exclude<AnnotationShape, { kind: 'note' }>,
  number: number,
  page: { readonly rotation: number; readonly box: PageBox },
  height: number = TAG_HEIGHT,
): NumberTag {
  const digitHeight = height * TAG_DIGIT_HEIGHT;
  const width = Math.max(height, numberWidth(number) * digitHeight + 2 * TAG_PADDING * height);
  const first = shape.kind === 'area' ? shape.geometry.quad : shape.geometry.quads[0];
  if (!first) throw new Error('A highlight has at least one quad.');

  const { right, up } = readerAxes(page.rotation);
  const [corner] = quadCorners(first);
  const [x0, y0, x1, y1] = page.box;
  const halfX = (Math.abs(right[0]) * width + Math.abs(up[0]) * height) / 2;
  const halfY = (Math.abs(right[1]) * width + Math.abs(up[1]) * height) / 2;
  return {
    center: [
      clampCenter(corner[0] + (right[0] * width + up[0] * height) / 2, x0, x1, halfX),
      clampCenter(corner[1] + (right[1] * width + up[1] * height) / 2, y0, y1, halfY),
    ],
    width,
    height,
    digitHeight,
  };
}
