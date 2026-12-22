import { appendBezierCurve, closePath, lineTo, moveTo, type PDFOperator } from 'pdf-lib';
import type { PdfPoint } from '../domain/model';
import { DIGIT_SPACING, DIGIT_WIDTH, numberWidth } from '../pdf/markLayout';

/**
 * Digits as stroked outlines, one unit high and DIGIT_WIDTH wide with the origin at the
 * bottom left. Drawing the numbers as shapes instead of text keeps them out of the page's
 * text: searching, copying and extracting still give exactly what the original contains.
 */
type Segment =
  | readonly ['M' | 'L', number, number]
  | readonly ['C', number, number, number, number, number, number]
  | readonly ['Z'];

const SIX: readonly Segment[] = [
  ['M', 0.51, 0.88], ['C', 0.46, 0.96, 0.4, 1, 0.31, 1], ['C', 0.12, 1, 0.03, 0.8, 0.03, 0.42],
  ['C', 0.03, 0.14, 0.14, 0, 0.31, 0], ['C', 0.47, 0, 0.58, 0.12, 0.58, 0.31],
  ['C', 0.58, 0.49, 0.47, 0.61, 0.32, 0.61], ['C', 0.17, 0.61, 0.06, 0.52, 0.03, 0.38],
];

/** A nine is a six turned upside down. */
const NINE = SIX.map((segment) =>
  segment.map((value, index) => (typeof value === 'number' ? (index % 2 === 1 ? DIGIT_WIDTH : 1) - value : value)),
) as unknown as readonly Segment[];

const DIGITS: readonly (readonly Segment[])[] = [
  [
    ['M', 0.3, 1], ['C', 0.49, 1, 0.58, 0.82, 0.58, 0.5], ['C', 0.58, 0.18, 0.49, 0, 0.3, 0],
    ['C', 0.11, 0, 0.02, 0.18, 0.02, 0.5], ['C', 0.02, 0.82, 0.11, 1, 0.3, 1], ['Z'],
  ],
  [['M', 0.1, 0.78], ['L', 0.36, 1], ['L', 0.36, 0]],
  [
    ['M', 0.04, 0.74], ['C', 0.06, 0.91, 0.16, 1, 0.3, 1], ['C', 0.46, 1, 0.56, 0.89, 0.56, 0.73],
    ['C', 0.56, 0.52, 0.38, 0.4, 0.04, 0], ['L', 0.58, 0],
  ],
  [
    ['M', 0.05, 0.82], ['C', 0.1, 0.94, 0.18, 1, 0.3, 1], ['C', 0.45, 1, 0.54, 0.9, 0.54, 0.77],
    ['C', 0.54, 0.62, 0.44, 0.54, 0.24, 0.54], ['C', 0.46, 0.54, 0.58, 0.44, 0.58, 0.28],
    ['C', 0.58, 0.1, 0.46, 0, 0.29, 0], ['C', 0.15, 0, 0.06, 0.07, 0.02, 0.19],
  ],
  [['M', 0.44, 0], ['L', 0.44, 1], ['L', 0.02, 0.29], ['L', 0.6, 0.29]],
  [
    ['M', 0.53, 1], ['L', 0.12, 1], ['L', 0.07, 0.53], ['C', 0.13, 0.6, 0.21, 0.63, 0.3, 0.63],
    ['C', 0.47, 0.63, 0.58, 0.51, 0.58, 0.32], ['C', 0.58, 0.12, 0.46, 0, 0.29, 0],
    ['C', 0.15, 0, 0.06, 0.07, 0.02, 0.18],
  ],
  SIX,
  [['M', 0.03, 1], ['L', 0.57, 1], ['L', 0.2, 0]],
  [
    ['M', 0.3, 0.54], ['C', 0.15, 0.54, 0.07, 0.64, 0.07, 0.77], ['C', 0.07, 0.91, 0.16, 1, 0.3, 1],
    ['C', 0.44, 1, 0.53, 0.91, 0.53, 0.77], ['C', 0.53, 0.64, 0.45, 0.54, 0.3, 0.54],
    ['C', 0.13, 0.54, 0.03, 0.43, 0.03, 0.27], ['C', 0.03, 0.1, 0.14, 0, 0.3, 0],
    ['C', 0.46, 0, 0.57, 0.1, 0.57, 0.27], ['C', 0.57, 0.43, 0.47, 0.54, 0.3, 0.54],
  ],
  NINE,
];

/** Stroke width that suits these outlines, relative to the digits' height. */
export const DIGIT_STROKE = 0.14;

/** Path operators for a number centered on a point and upright along the given axes. */
export function numberPath(
  number: number,
  center: PdfPoint,
  height: number,
  { right, up }: { readonly right: PdfPoint; readonly up: PdfPoint },
): PDFOperator[] {
  const start = -numberWidth(number) / 2;
  return [...String(number)].flatMap((digit, index) => {
    const offset = start + index * (DIGIT_WIDTH + DIGIT_SPACING);
    const place = (x: number, y: number): PdfPoint => {
      const across = (offset + x) * height;
      const upward = (y - 0.5) * height;
      return [
        center[0] + right[0] * across + up[0] * upward,
        center[1] + right[1] * across + up[1] * upward,
      ];
    };
    return (DIGITS[Number(digit)] ?? []).map((segment) => {
      switch (segment[0]) {
        case 'M':
          return moveTo(...place(segment[1], segment[2]));
        case 'L':
          return lineTo(...place(segment[1], segment[2]));
        case 'C':
          return appendBezierCurve(
            ...place(segment[1], segment[2]),
            ...place(segment[3], segment[4]),
            ...place(segment[5], segment[6]),
          );
        case 'Z':
          return closePath();
      }
    });
  });
}
